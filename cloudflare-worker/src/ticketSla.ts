import { sendFcmPushNotification } from './fcm';

/**
 * Response time (SLA) of assigned tickets.
 *
 * The server holds no ticket content, only who has to answer until when. When the time is over it wakes the phone of
 * the ticket owner (and later the phone of the late admin); that phone seals the ticket for the next admin.
 * One row per ticket decides which phone may move it, so two phones can never move the same ticket.
 */
export const MAX_SLA_STAGE = 3;
/** The owner's phone gets this head start before the phone of the late admin is woken too. */
const SECOND_PHONE_AFTER_MS = 10 * 60_000;
/** Clocks of phones and server may differ a little. */
const CLOCK_TOLERANCE_MS = 2 * 60_000;
const KEEP_MS = 30 * 24 * 3600_000;
const PUSH_BATCH = 100;
/** Year 9999: the row only tells which admin has the ticket */
export const NO_LIMIT = 253_402_300_799_000;
const BLIND_ID = /^blind_[0-9a-f]{32}$/;

interface SlaEnv {
  DB?: D1Database;
  FIREBASE_SERVICE_ACCOUNT?: string;
}

export interface SlaRow {
  ticket_id: string;
  enterprise_blind_id: string;
  owner_blind_id: string;
  admin_blind_id: string;
  limit_minutes: number;
  stage: number;
  passed_admins: string;
  due_at: number;
  signalled: number;
}

export async function createSlaTable(db: D1Database): Promise<void> {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS whitedesk_ticket_sla (
       ticket_id TEXT PRIMARY KEY,
       enterprise_blind_id TEXT NOT NULL,
       owner_blind_id TEXT NOT NULL,
       admin_blind_id TEXT NOT NULL,
       limit_minutes INTEGER NOT NULL,
       stage INTEGER NOT NULL DEFAULT 0,
       passed_admins TEXT NOT NULL DEFAULT '[]',
       due_at INTEGER NOT NULL,
       signalled INTEGER NOT NULL DEFAULT 0,
       updated_at INTEGER NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS idx_whitedesk_ticket_sla_due ON whitedesk_ticket_sla(signalled, due_at)',
  ]) {
    await db.prepare(sql).run();
  }
}

/** Minutes set by the enterprise; 0 when the feature is off. */
export async function getSlaMinutes(db: D1Database, enterpriseId: string): Promise<number> {
  const row = await db
    .prepare('SELECT advanced_features_config AS cfg FROM whitedesk_enterprises WHERE enterprise_blind_id = ?')
    .bind(enterpriseId)
    .first<{ cfg: string | null }>();
  try {
    const esc = JSON.parse(row?.cfg || '{}')?.escalation;
    if (!esc?.enabled) return 0;
    const minutes = Math.round(Number(esc.slaMinutes) || Number(esc.slaHours) * 60 || 0);
    return minutes > 0 ? Math.min(minutes, 7 * 24 * 60) : 0;
  } catch {
    return 0;
  }
}

const readRow = (db: D1Database, ticketId: string) =>
  db.prepare('SELECT * FROM whitedesk_ticket_sla WHERE ticket_id = ?').bind(ticketId).first<SlaRow>();

export const passedOf = (row: SlaRow): string[] => {
  try {
    const list = JSON.parse(row.passed_admins);
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
};

/** A new ticket was assigned. Returns the minutes the admin has. */
export async function startSla(
  db: D1Database,
  p: { ticketId: string; enterpriseId: string; ownerId: string; adminId: string; now: number; remember?: boolean }
): Promise<number> {
  const minutes = await getSlaMinutes(db, p.enterpriseId);
  // `remember`: a ticket from the pool is noted without a time limit too, so its later messages reach the same admin
  if ((!minutes && !p.remember) || !p.ticketId) return minutes;
  await db
    .prepare(
      `INSERT OR IGNORE INTO whitedesk_ticket_sla
         (ticket_id, enterprise_blind_id, owner_blind_id, admin_blind_id, limit_minutes, due_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(p.ticketId, p.enterpriseId, p.ownerId, p.adminId, minutes, minutes ? p.now + minutes * 60_000 : NO_LIMIT, p.now)
    .run();
  return minutes;
}

export type SlaMoveCheck = { ok: true; row: SlaRow; exclude: string[] } | { ok: false; status: number; error: string };

/** May this caller take the ticket away from this admin now? */
export async function checkSlaMove(
  db: D1Database,
  p: { ticketId: string; callerId: string; fromAdminId: string; now: number }
): Promise<SlaMoveCheck> {
  const row = await readRow(db, p.ticketId);
  if (!row) return { ok: false, status: 409, error: 'ERR_SLA_NOT_ACTIVE' };
  if (p.callerId !== row.owner_blind_id && p.callerId !== row.admin_blind_id) {
    return { ok: false, status: 403, error: 'ERR_SLA_NOT_PARTICIPANT' };
  }
  if (row.admin_blind_id !== p.fromAdminId) return { ok: false, status: 409, error: 'ERR_SLA_ALREADY_MOVED' };
  if (row.stage >= MAX_SLA_STAGE) return { ok: false, status: 409, error: 'ERR_SLA_NOT_ACTIVE' };
  if (row.due_at > p.now + CLOCK_TOLERANCE_MS) return { ok: false, status: 409, error: 'ERR_SLA_NOT_DUE' };
  return { ok: true, row, exclude: [...passedOf(row), row.admin_blind_id] };
}

/** Nobody else is available: the ticket stays where it is and is looked at again after one more period. */
export async function postponeSla(db: D1Database, row: SlaRow, now: number): Promise<void> {
  await db
    .prepare('UPDATE whitedesk_ticket_sla SET due_at = ?, signalled = 0, updated_at = ? WHERE ticket_id = ? AND admin_blind_id = ?')
    .bind(now + row.limit_minutes * 60_000, now, row.ticket_id, row.admin_blind_id)
    .run();
}

/** Only one caller gets `true` for the same step. */
export async function claimSlaMove(db: D1Database, row: SlaRow, toAdminId: string, now: number): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE whitedesk_ticket_sla SET admin_blind_id = ?, stage = stage + 1, passed_admins = ?, due_at = ?, signalled = 0, updated_at = ?
       WHERE ticket_id = ? AND admin_blind_id = ? AND stage = ?`
    )
    .bind(
      toAdminId,
      JSON.stringify([...passedOf(row), row.admin_blind_id]),
      now + row.limit_minutes * 60_000,
      now,
      row.ticket_id,
      row.admin_blind_id,
      row.stage
    )
    .run();
  return Number(res.meta?.changes || 0) > 0;
}

/** The sealed copies could not be stored: the step is taken back. */
export async function undoSlaMove(db: D1Database, row: SlaRow, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE whitedesk_ticket_sla SET admin_blind_id = ?, stage = ?, passed_admins = ?, due_at = ?, signalled = 1, updated_at = ?
       WHERE ticket_id = ?`
    )
    .bind(row.admin_blind_id, row.stage, row.passed_admins, row.due_at, now, row.ticket_id)
    .run();
}

/**
 * The sender says what his message means, because the server cannot read it:
 * `answered` ends the watch, `taken_over` gives a colleague who accepted the ticket his own period.
 */
export async function applySlaEvent(
  db: D1Database,
  p: { ticketId: string; event: unknown; adminId: string; enterpriseId: string; now: number }
): Promise<void> {
  if (p.event === 'answered') {
    // The row stays: a message sent before the owner knew his admin still finds him
    await db
      .prepare('UPDATE whitedesk_ticket_sla SET limit_minutes = 0, due_at = ?, updated_at = ? WHERE ticket_id = ? AND enterprise_blind_id = ?')
      .bind(NO_LIMIT, p.now, p.ticketId, p.enterpriseId)
      .run();
  } else if (p.event === 'taken_over') {
    await db
      .prepare(
        `UPDATE whitedesk_ticket_sla SET admin_blind_id = ?, due_at = CASE WHEN limit_minutes > 0 THEN ? + limit_minutes * 60000 ELSE due_at END, signalled = 0, updated_at = ?
         WHERE ticket_id = ? AND enterprise_blind_id = ? AND admin_blind_id <> ?`
      )
      .bind(p.adminId, p.now, p.now, p.ticketId, p.enterpriseId, p.adminId)
      .run();
  }
}

/** Every few minutes: wakes the phones of tickets whose time is over. One indexed read when there is nothing to do. */
export async function signalDueSla(env: SlaEnv, now: number): Promise<void> {
  if (!env.DB) return;
  const { results } = await env.DB
    .prepare(
      `SELECT ticket_id, owner_blind_id, admin_blind_id, signalled FROM whitedesk_ticket_sla
       WHERE stage < ? AND ((signalled = 0 AND due_at <= ?) OR (signalled = 1 AND due_at <= ?))
       ORDER BY due_at LIMIT ?`
    )
    .bind(MAX_SLA_STAGE, now, now - SECOND_PHONE_AFTER_MS, PUSH_BATCH)
    .all<SlaRow>();
  const rows = results || [];
  if (rows.length === 0) return;
  await env.DB.batch(
    rows.map((r) =>
      env.DB!
        .prepare('UPDATE whitedesk_ticket_sla SET signalled = ? WHERE ticket_id = ? AND admin_blind_id = ?')
        .bind(Number(r.signalled) + 1, r.ticket_id, r.admin_blind_id)
    )
  );
  const people = new Set(rows.map((r) => (Number(r.signalled) === 0 ? r.owner_blind_id : r.admin_blind_id)).filter((id) => BLIND_ID.test(id)));
  // `helpdesk_message` from oneself is dropped without a sound by app versions that do not know `silent`
  await Promise.allSettled(
    Array.from(people).map((id) =>
      sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, [`topic:${id}`], {
        priority: 'high',
        ttl: '86400s',
        data: { type: 'helpdesk_message', silent: 'authority_refresh', sla: '1', callerWhiteId: id },
      })
    )
  );
}

export async function purgeOldSla(db: D1Database, now: number): Promise<void> {
  await db.prepare('DELETE FROM whitedesk_ticket_sla WHERE updated_at < ?').bind(now - KEEP_MS).run();
}
