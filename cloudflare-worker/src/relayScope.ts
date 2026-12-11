import type { AuthenticatedCaller } from './securityAuth';

/**
 * Enterprise isolation for relay messages, twin tickets and push notifications.
 *
 * A caller may only reach recipients of an enterprise they belong to. The single exception is the support line
 * between a Global Admin and TheWhite. The enterprise is always decided here, never taken from the request as is.
 */

export type RelayScope =
  | { ok: true; enterpriseId: string | null; recipient: string; isEnterpriseRecipient: boolean }
  | { ok: false; error: string };

const ROOT_ALIASES = new Set(['blind_thewhite_root', 'thewhite']);
const UNADDRESSED = new Set(['', 'default', 'unassigned']);
const POOL_RECIPIENT = /^ent_(.+)_global_admins_pool$/;
const DENIED = 'ERR_CROSS_ENTERPRISE_RECIPIENT: recipient is not reachable from your enterprise';

/** TheWhite is identified only by its flag; an enterprise name can be chosen by anyone. */
export async function getRootEnterpriseId(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare(
      'SELECT enterprise_blind_id FROM whitedesk_enterprises WHERE is_founder_enterprise = 1 ORDER BY created_at ASC LIMIT 1'
    )
    .first<{ enterprise_blind_id: string }>();
  return row?.enterprise_blind_id ? String(row.enterprise_blind_id) : null;
}

export async function resolveRelayScope(
  db: D1Database,
  caller: AuthenticatedCaller,
  params: { recipient?: string | null; requestedEnterprise?: string | null }
): Promise<RelayScope> {
  const root = await getRootEnterpriseId(db);
  const toEnterpriseId = (raw?: string | null): string => {
    const clean = String(raw || '').trim();
    return ROOT_ALIASES.has(clean.toLowerCase()) && root ? root : clean;
  };

  const own = [caller.adminEnterpriseBlindId, caller.userEnterpriseBlindId].filter(Boolean) as string[];
  const canAskSupport =
    caller.isActiveAdmin && (caller.role === 'global_admin' || caller.role === 'founder') && Boolean(root);
  const isRootAdmin = caller.isActiveAdmin && Boolean(root) && caller.adminEnterpriseBlindId === root;
  const reachable = (id: string) => own.includes(id) || (canAskSupport && id === root);

  const requestedRaw = toEnterpriseId(params.requestedEnterprise);
  const requested = UNADDRESSED.has(requestedRaw.toLowerCase()) ? '' : requestedRaw;
  const rawRecipient = String(params.recipient || '').trim();
  const recipient = rawRecipient.toLowerCase();

  if (recipient === caller.blindId) {
    return {
      ok: true,
      enterpriseId: requested && reachable(requested) ? requested : own[0] || null,
      recipient,
      isEnterpriseRecipient: false,
    };
  }

  // Addressed to an enterprise (pool, discussion) instead of a person
  const pool = POOL_RECIPIENT.exec(rawRecipient);
  const addressed = toEnterpriseId(pool ? pool[1] : rawRecipient);
  const isUnaddressed = UNADDRESSED.has(recipient);
  if (isUnaddressed || pool || addressed === root || own.includes(addressed) || recipient.startsWith('ent_')) {
    const target = isUnaddressed ? requested || own[0] || '' : addressed;
    if (!target || !reachable(target)) return { ok: false, error: DENIED };
    return { ok: true, enterpriseId: target, recipient: target.toLowerCase(), isEnterpriseRecipient: true };
  }

  // Addressed to a person
  const { results } = await db
    .prepare(
      `SELECT enterprise_blind_id, role, is_active FROM whitedesk_admins WHERE white_id = ? OR blind_id = ?
       UNION ALL
       SELECT enterprise_blind_id, 'user' AS role, 1 AS is_active FROM whitedesk_user_bindings
       WHERE user_blind_id = ? AND status <> 'removed'`
    )
    .bind(recipient, recipient, recipient)
    .all<{ enterprise_blind_id: string | null; role: string; is_active: number }>();
  const memberships = results || [];
  const candidates = memberships
    .map((m) => String(m.enterprise_blind_id || ''))
    .filter((id) => id && own.includes(id));
  const isSupport =
    (canAskSupport && memberships.some((m) => m.role !== 'user' && m.enterprise_blind_id === root)) ||
    (isRootAdmin && memberships.some((m) => m.role === 'global_admin' && Number(m.is_active) === 1));
  if (isSupport && root) candidates.push(root);
  if (candidates.length === 0) return { ok: false, error: DENIED };
  return {
    ok: true,
    enterpriseId: requested && candidates.includes(requested) ? requested : candidates[0],
    recipient,
    isEnterpriseRecipient: false,
  };
}

/** Active admins of one enterprise, as blind ids. */
export async function listActiveAdminIds(db: D1Database, enterpriseId: string, unitId?: string | null): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT COALESCE(blind_id, white_id) AS bid, unit_id FROM whitedesk_admins
       WHERE enterprise_blind_id = ? AND is_active = 1`
    )
    .bind(enterpriseId)
    .all<{ bid: string | null; unit_id: string | null }>();
  return (results || [])
    .filter((r) => {
      const unit = String(r.unit_id || '').toLowerCase();
      return !unitId || !unit || unit === 'all' || unit === 'default' || unit === unitId;
    })
    .map((r) => String(r.bid || '').toLowerCase())
    .filter(Boolean);
}

/** Keeps only the given ids that are admins or approved users of the enterprise. */
export async function filterEnterpriseMembers(db: D1Database, enterpriseId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT user_blind_id AS bid FROM whitedesk_user_bindings
       WHERE enterprise_blind_id = ? AND status IN ('approved', 'active')`
    )
    .bind(enterpriseId)
    .all<{ bid: string | null }>();
  const members = new Set((results || []).map((r) => String(r.bid || '').toLowerCase()));
  for (const id of await listActiveAdminIds(db, enterpriseId)) members.add(id);
  return ids.filter((id) => members.has(id.toLowerCase()));
}
