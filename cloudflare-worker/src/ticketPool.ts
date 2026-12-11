import { sendFcmPushNotification } from './fcm';
import { applySlaEvent, claimSlaMove, MAX_SLA_STAGE, passedOf, startSla, type SlaRow } from './ticketSla';

/**
 * Tickets that were opened while no admin was available wait in the pool of the enterprise.
 * They are shared among the admins like new tickets, one by one by the lowest counter. The first admin who opens the
 * app no longer takes all of them. Every row of one ticket goes to the same admin; all admins can open the envelope.
 */

/** A colleague who returns within this time keeps his share waiting; otherwise somebody who is here gets it. */
const WAIT_FOR_COLLEAGUE_MS = 60 * 60_000;
const BATCH = 50;

interface PoolEnv {
  DB?: D1Database;
  FIREBASE_SERVICE_ACCOUNT?: string;
}

interface Member {
  id: string;
  unit: string;
  counter: number;
  backAt: number;
}

/** Counter after getting one ticket. Somebody far behind (new, or back from a long absence) gets one, not all. */
export function nextCounter(own: number, others: number[]): number {
  return Math.max(own + 1, others.length > 0 ? Math.min(...others) : 0);
}

async function loadTeam(db: D1Database, enterpriseId: string, now: number): Promise<Member[]> {
  const { results } = await db
    .prepare(
      `SELECT COALESCE(blind_id, white_id) AS id, unit_id, counter, snooze_until FROM whitedesk_admins
       WHERE enterprise_blind_id = ? AND (is_active = 1 OR snooze_until > ?) AND pub_key IS NOT NULL AND pub_key != ''`
    )
    .bind(enterpriseId, now)
    .all<any>();
  return (results || []).map((a) => ({
    id: String(a.id).toLowerCase(),
    unit: String(a.unit_id || 'default').toLowerCase(),
    counter: Number(a.counter || 0),
    backAt: Number(a.snooze_until || 0) > now ? Number(a.snooze_until) : 0,
  }));
}

/** Who may get the ticket, lowest counter first. Only those it was sealed for: a later colleague could never open it. */
function candidates(team: Member[], envelope: string, unitId: string | null, except: string[]): Member[] {
  const unit = String(unitId || 'default').toLowerCase();
  const readers = team.filter((a) => !except.includes(a.id) && envelope.includes(`"to":"${a.id}"`));
  const inUnit = readers.filter((a) => unit === 'default' || unit === 'all' || [unit, 'default', 'all'].includes(a.unit));
  return (inUnit.length > 0 ? inUnit : readers).sort((a, b) => a.counter - b.counter);
}

async function countTicket(db: D1Database, enterpriseId: string, to: Member, pool: Member[]): Promise<void> {
  to.counter = nextCounter(to.counter, pool.filter((a) => a !== to).map((a) => a.counter));
  await db
    .prepare(
      `UPDATE whitedesk_admins SET counter = MAX(COALESCE(counter, 0) + 1, ?), open_tickets = COALESCE(open_tickets, 0) + 1
       WHERE (blind_id = ? OR white_id = ?) AND enterprise_blind_id = ?`
    )
    .bind(to.counter, to.id, to.id, enterpriseId)
    .run();
}

/** The phone fetches its tickets without a screen; the content never passes through the notification. */
export async function wake(env: PoolEnv, ids: Iterable<string>): Promise<void> {
  await Promise.allSettled(
    Array.from(ids).map((id) =>
      sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, [`topic:${id}`], {
        priority: 'high',
        ttl: '86400s',
        data: { type: 'helpdesk_message', silent: 'authority_refresh', sla: '1', callerWhiteId: id },
      })
    )
  );
}

export async function distributePool(env: PoolEnv, enterpriseId: string, now: number, skipPushTo?: string): Promise<void> {
  const db = env.DB;
  if (!db || !enterpriseId) return;
  const { results: rows } = await db
    .prepare(
      `SELECT ticket_id, sender_blind_id, unit_id, encrypted_payload, MIN(created_at) AS at FROM transient_messages
       WHERE enterprise_blind_id = ? AND is_unassigned = 1 GROUP BY ticket_id ORDER BY at LIMIT ?`
    )
    .bind(enterpriseId, BATCH)
    .all<{ ticket_id: string; sender_blind_id: string; unit_id: string | null; encrypted_payload: string }>();
  if (!rows?.length) return;
  const team = await loadTeam(db, enterpriseId, now);
  if (!team.some((a) => a.backAt === 0)) return;

  const woken = new Set<string>();
  for (const row of rows) {
    const ownerId = String(row.sender_blind_id || '').toLowerCase();
    const known = await db
      .prepare('SELECT admin_blind_id AS id FROM whitedesk_ticket_sla WHERE ticket_id = ? AND enterprise_blind_id = ?')
      .bind(row.ticket_id, enterpriseId)
      .first<{ id: string }>();
    // A later message of a ticket that was shared before follows it
    const holder = known ? team.find((a) => a.id === known.id) : undefined;
    const pool = candidates(team, String(row.encrypted_payload), row.unit_id, [ownerId]);
    let chosen = holder || pool[0];
    if (!holder && chosen && chosen.backAt > now + WAIT_FOR_COLLEAGUE_MS) chosen = pool.find((a) => a.backAt === 0) as Member;
    if (!chosen) continue;
    if (!holder && chosen.backAt > 0) {
      // His share stays in the pool until he is back; the counter only counts for this round
      chosen.counter = nextCounter(chosen.counter, pool.filter((a) => a !== chosen).map((a) => a.counter));
      continue;
    }
    const taken = await db
      .prepare('UPDATE transient_messages SET recipient_blind_id = ?, is_unassigned = 0 WHERE ticket_id = ? AND enterprise_blind_id = ? AND is_unassigned = 1')
      .bind(chosen.id, row.ticket_id, enterpriseId)
      .run();
    if (!taken.meta?.changes) continue;
    if (!holder) {
      await countTicket(db, enterpriseId, chosen, pool);
      await startSla(db, { ticketId: row.ticket_id, enterpriseId, ownerId, adminId: chosen.id, now, remember: true });
      if (known) await applySlaEvent(db, { ticketId: row.ticket_id, event: 'taken_over', adminId: chosen.id, enterpriseId, now });
    }
    if (chosen.id !== skipPushTo) woken.add(chosen.id);
  }
  await wake(env, woken);
}

/**
 * A shared ticket whose admin never fetched it: the owner does not know this admin, so no phone can move it.
 * The envelope is still here and the colleagues can open it, so the server passes it on.
 */
async function passOnUnfetched(env: PoolEnv, now: number): Promise<void> {
  const db = env.DB!;
  const { results } = await db
    .prepare(
      `SELECT s.*, m.encrypted_payload, m.unit_id FROM whitedesk_ticket_sla s
       JOIN transient_messages m ON m.ticket_id = s.ticket_id AND m.recipient_blind_id = s.admin_blind_id
       WHERE s.signalled IN (0, 1, 2) AND s.due_at <= ? AND s.stage < ? AND m.encrypted_payload LIKE 'WD1M:%'
       GROUP BY s.ticket_id LIMIT ?`
    )
    .bind(now, MAX_SLA_STAGE, BATCH)
    .all<SlaRow & { encrypted_payload: string; unit_id: string | null }>();
  const woken = new Set<string>();
  for (const row of results || []) {
    const enterpriseId = row.enterprise_blind_id;
    const team = (await loadTeam(db, enterpriseId, now)).filter((a) => a.backAt === 0);
    const pool = candidates(team, row.encrypted_payload, row.unit_id, [...passedOf(row), row.admin_blind_id, row.owner_blind_id]);
    if (!pool[0] || !(await claimSlaMove(db, row, pool[0].id, now))) continue;
    await db
      .prepare('UPDATE transient_messages SET recipient_blind_id = ? WHERE ticket_id = ? AND enterprise_blind_id = ? AND recipient_blind_id = ?')
      .bind(pool[0].id, row.ticket_id, enterpriseId, row.admin_blind_id)
      .run();
    await db
      .prepare(
        `UPDATE whitedesk_admins SET open_tickets = MAX(0, COALESCE(open_tickets, 0) - 1)
         WHERE (blind_id = ? OR white_id = ?) AND enterprise_blind_id = ?`
      )
      .bind(row.admin_blind_id, row.admin_blind_id, enterpriseId)
      .run();
    await countTicket(db, enterpriseId, pool[0], team);
    woken.add(pool[0].id);
  }
  await wake(env, woken);
}

/** Every few minutes: somebody may be back from a break. */
export async function distributeAllPools(env: PoolEnv, now: number): Promise<void> {
  if (!env.DB) return;
  const { results } = await env.DB
    .prepare('SELECT DISTINCT enterprise_blind_id AS id FROM transient_messages WHERE is_unassigned = 1 LIMIT 50')
    .all<{ id: string | null }>();
  for (const r of results || []) if (r.id) await distributePool(env, String(r.id), now);
  await passOnUnfetched(env, now);
}

/** Tickets and replies have an id like `msg_x.y`; the rest are small notices. */
const TRACKED = "id LIKE 'msg%.%' AND COALESCE(ticket_type, 'ticket') <> 'discussion'";
const NOTICE_KEEP_MS = 30 * 24 * 60 * 60_000;

/**
 * Deletes what nobody fetched in time. The sender gets an empty notice in its place, so his phone can send the
 * message again; the content itself is gone.
 */
export async function purgeExpiredMessages(env: PoolEnv, now: number): Promise<void> {
  const db = env.DB!;
  const { results } = await db
    .prepare(`SELECT DISTINCT sender_blind_id AS id FROM transient_messages WHERE expires_at < ? AND ${TRACKED} LIMIT 200`)
    .bind(now)
    .all<{ id: string }>();
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO transient_messages (id, ticket_id, ticket_type, enterprise_blind_id, unit_id, app_id,
           recipient_blind_id, sender_blind_id, encrypted_payload, created_at, expires_at)
         SELECT 'und_' || id, ticket_id, ticket_type, enterprise_blind_id, unit_id, app_id,
           sender_blind_id, recipient_blind_id, 'WDN1:UNDELIVERED', ?, ? FROM transient_messages WHERE expires_at < ? AND ${TRACKED}`
      )
      .bind(now, now + NOTICE_KEEP_MS, now),
    db.prepare('DELETE FROM transient_messages WHERE expires_at < ?').bind(now),
  ]);
  await wake(env, (results || []).map((r) => r.id));
}
