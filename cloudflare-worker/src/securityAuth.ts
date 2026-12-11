/**
 * WhiteDesk Edge Security, Request Authentication & Unified Code Engine
 * ---------------------------------------------------------------------------
 * Used inside Cloudflare Worker (`cloudflare-worker/src/index.ts`):
 * - Authenticates every request via P-256 ECDSA headers (`whitedesk-auth-v1`) + D1 nonce table.
 * - Resolves caller's authoritative role & enterprise strictly from D1 (`whitedesk_admins` / `whitedesk_user_bindings`).
 * - Provides the single unified server-side CSPRNG code generator & atomic `DB.batch` claimer:
 *   `tw_founder_<48hex>` (24h), `ga_cosmos_<48hex>` (24h), `adm_oper_<48hex>` (12d),
 *   `usr_div_<48hex>` (7d), `wd_prof_<48hex>` (10m single-use same-identity).
 * - Seals invite codes to `WDRUN_CODE_PUBKEY` (`WD1:` envelope) and stores ONLY `sha256:<hex>` in D1!
 */

import { NO_LIMIT } from './ticketSla';
import {
  WDRUN_ROOT_SIGN_PUBKEY,
  WDRUN_DEFAULT_CODE_WRAP_PUBKEY,
  isValidP256PublicKey,
  computeBlindIdFromPublicKey,
  normalizeOrDeriveBlindId,
  sha256Hex,
  csprngHex,
  buildCanonicalAuthString,
  verifyUtf8WithP256,
  sealTextToPublicKey,
  isWd1TextEnvelope,
  buildAdminAuthorityCanonicalString,
} from '../../src/whitedesk-sdk/core/wdEnvelopeCrypto';

export {
  WDRUN_ROOT_SIGN_PUBKEY,
  WDRUN_DEFAULT_CODE_WRAP_PUBKEY,
  isValidP256PublicKey,
  computeBlindIdFromPublicKey,
  normalizeOrDeriveBlindId,
  sha256Hex,
  csprngHex,
  sealTextToPublicKey,
  isWd1TextEnvelope,
  verifyUtf8WithP256,
  buildAdminAuthorityCanonicalString,
};

export type CallerRole = 'founder' | 'global_admin' | 'admin' | 'user' | 'none';

export interface AuthenticatedCaller {
  blindId: string;
  publicKeyHex: string;
  role: CallerRole;
  adminEnterpriseBlindId: string | null;
  userEnterpriseBlindId: string | null;
  effectiveEnterpriseBlindId: string | null;
  orgId: string | null;
  appId: string | null;
  alias: string | null;
  isActiveAdmin: boolean;
  isBlockedUser: boolean;
  /** Enterprise that deleted this user; only a new code lets them in again */
  removedFromEnterpriseBlindId: string | null;
  rawBodyText: string;
  rawBodyBytes: Uint8Array;
}

const AUTH_MAX_SKEW_MS = 5 * 60 * 1000; // 5 minutes
const NONCE_RETENTION_MS = 10 * 60 * 1000; // 10 minutes
let _lastNoncePurgeAt = 0;

/**
 * One-time, idempotent D1 naming migration: every table uses `enterprise_*` (never `tenant_*`).
 * Renames legacy columns in place (SQLite keeps data and index definitions). Runs once per isolate.
 */
let _enterpriseNamingMigrated = false;
const ENTERPRISE_COLUMN_RENAMES: Array<[string, string, string]> = [
  ['whitedesk_user_bindings', 'tenant_blind_id', 'enterprise_blind_id'],
  ['whitedesk_recovery_hashes', 'tenant_blind_id', 'enterprise_blind_id'],
  ['whitedesk_approvals', 'tenant_blind_id', 'enterprise_blind_id'],
  ['whitedesk_approvals', 'tenant_name', 'enterprise_name'],
  ['whitedesk_enterprises', 'is_founder_tenant', 'is_founder_enterprise'],
  // org → unit: a sub-division of an enterprise is a `unit`
  ['whitedesk_units', 'org_id', 'unit_id'],
  ['whitedesk_apps', 'org_id', 'unit_id'],
  ['whitedesk_categories', 'org_id', 'unit_id'],
  ['whitedesk_admins', 'org_id', 'unit_id'],
  ['whitedesk_admin_preregistrations', 'org_id', 'unit_id'],
  ['whitedesk_user_bindings', 'org_id', 'unit_id'],
  ['whitedesk_recovery_hashes', 'org_id', 'unit_id'],
  ['whitedesk_ticket_ratings', 'org_id', 'unit_id'],
  ['whitedesk_sdk_bridges', 'org_id', 'unit_id'],
  ['transient_messages', 'org_id', 'unit_id'],
  ['whitedesk_approvals', 'target_org_id', 'target_unit_id'],
];
const TABLE_RENAMES: Array<[string, string]> = [['whitedesk_orgs', 'whitedesk_units']];
/** `org_blind_id` always held a value derived from the unit id and is no longer read or written. */
const DROPPED_COLUMNS: Array<[string, string]> = [
  ['whitedesk_apps', 'org_blind_id'],
  ['whitedesk_units', 'org_blind_id'],
  ['whitedesk_recovery_hashes', 'org_blind_id'],
];
export async function ensureEnterpriseNaming(db: D1Database): Promise<void> {
  if (_enterpriseNamingMigrated) return;
  for (const [oldTable, newTable] of TABLE_RENAMES) {
    try {
      const { results } = await db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)`)
        .bind(oldTable, newTable)
        .all<{ name: string }>();
      const names = new Set((results || []).map((r) => String(r.name)));
      if (names.has(oldTable) && !names.has(newTable)) {
        await db.prepare(`ALTER TABLE ${oldTable} RENAME TO ${newTable}`).run();
      }
    } catch (e) {
      console.warn(`[naming-migration] ${oldTable} -> ${newTable} failed:`, e);
      return; // retry on next request in this isolate
    }
  }
  for (const [table, oldCol, newCol] of ENTERPRISE_COLUMN_RENAMES) {
    try {
      const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      const cols = new Set((results || []).map((r) => String(r.name)));
      if (cols.has(oldCol) && !cols.has(newCol)) {
        await db.prepare(`ALTER TABLE ${table} RENAME COLUMN ${oldCol} TO ${newCol}`).run();
      }
    } catch (e) {
      console.warn(`[naming-migration] ${table}.${oldCol} -> ${newCol} failed:`, e);
      return; // retry on next request in this isolate
    }
  }
  try {
    await db.prepare('DROP INDEX IF EXISTS idx_whitedesk_hashes_tenant').run();
    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_whitedesk_hashes_enterprise ON whitedesk_recovery_hashes(enterprise_blind_id, type)')
      .run();
  } catch {}
  for (const [table, col] of DROPPED_COLUMNS) {
    try {
      const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      if ((results || []).some((r) => String(r.name) === col)) {
        await db.prepare(`ALTER TABLE ${table} DROP COLUMN ${col}`).run();
      }
    } catch (e) {
      console.warn(`[naming-migration] drop ${table}.${col} failed:`, e);
    }
  }
  _enterpriseNamingMigrated = true;
}

const _enterpriseCreateRate = new Map<string, { count: number; resetAt: number }>();
const _endpointRateMap = new Map<string, { count: number; resetAt: number }>();

export const MAX_JSON_BODY_BYTES = 1_048_576; // 1 MB hard cap for JSON API bodies

export function checkEndpointRateLimit(
  bucketKey: string,
  maxRequests: number = 15,
  windowMs: number = 60_000
): boolean {
  const now = Date.now();
  const entry = _endpointRateMap.get(bucketKey);
  if (entry && now < entry.resetAt) {
    if (entry.count >= maxRequests) return false;
    entry.count += 1;
    return true;
  }
  if (_endpointRateMap.size > 5000) {
    for (const [k, v] of _endpointRateMap.entries()) {
      if (now >= v.resetAt) _endpointRateMap.delete(k);
    }
  }
  _endpointRateMap.set(bucketKey, { count: 1, resetAt: now + windowMs });
  return true;
}

export function checkEnterpriseCreateRateLimit(blindId: string): boolean {
  const now = Date.now();
  const entry = _enterpriseCreateRate.get(blindId);
  if (entry && now < entry.resetAt) {
    if (entry.count >= 3) return false;
    entry.count += 1;
    return true;
  }
  _enterpriseCreateRate.set(blindId, { count: 1, resetAt: now + 60 * 60 * 1000 });
  return true;
}

export function roleRank(role: CallerRole | string): number {
  switch (role) {
    case 'founder':
    case 'master':
      return 3;
    case 'global_admin':
      return 2;
    case 'admin':
      return 1;
    case 'user':
      return 0;
    default:
      return -1;
  }
}

export function isFounderTenantEquivalent(tenantId?: string | null): boolean {
  const clean = String(tenantId || '').trim().toLowerCase();
  return (
    clean === 'blind_thewhite_root' ||
    clean === 'blind_11fcac28453c3eaa3a06a5db6caf4ca1' ||
    clean === 'thewhite'
  );
}

export function canCallerAccessTenant(
  caller: AuthenticatedCaller,
  targetTenantBlindId?: string | null,
  requireAdmin: boolean = false
): boolean {
  // Founder has no authority inside customer enterprises: same membership rule as every other admin.
  const target = String(targetTenantBlindId || '').trim();
  if (!target || target === 'all') {
    return false;
  }
  if (requireAdmin) {
    if (!caller.isActiveAdmin) return false;
    if (!['founder', 'global_admin', 'admin'].includes(caller.role)) return false;
    return caller.adminEnterpriseBlindId === target;
  }
  return (
    (caller.isActiveAdmin && caller.adminEnterpriseBlindId === target) ||
    (!caller.isBlockedUser && caller.userEnterpriseBlindId === target)
  );
}

export function canCallerManageTenant(
  caller: AuthenticatedCaller,
  targetTenantBlindId?: string | null
): boolean {
  const target = String(targetTenantBlindId || '').trim();
  if (!target || target === 'all') return false;
  return (
    caller.isActiveAdmin &&
    (caller.role === 'global_admin' || caller.role === 'founder') &&
    caller.adminEnterpriseBlindId === target
  );
}

/**
 * Authenticates an HTTP request via `X-WD-*` P-256 ECDSA headers, records the single-use nonce in D1,
 * registers/updates the caller's verified public key in `whitedesk_public_keys`, and loads the caller's
 * authoritative role & enterprise bindings from D1.
 */
export async function authenticateSignedRequest(
  request: Request,
  db: D1Database,
  options?: { preReadBodyBytes?: Uint8Array }
): Promise<{ ok: true; caller: AuthenticatedCaller } | { ok: false; status: number; error: string }> {
  const headerBlind = (request.headers.get('X-WD-Blind-Id') || request.headers.get('x-wd-blind-id') || '')
    .trim()
    .toLowerCase();
  const headerPub = (request.headers.get('X-WD-Public-Key') || request.headers.get('x-wd-public-key') || '')
    .trim()
    .toLowerCase();
  const headerTs = (request.headers.get('X-WD-Timestamp') || request.headers.get('x-wd-timestamp') || '').trim();
  const headerNonce = (request.headers.get('X-WD-Nonce') || request.headers.get('x-wd-nonce') || '')
    .trim()
    .toLowerCase();
  const headerSig = (request.headers.get('X-WD-Signature') || request.headers.get('x-wd-signature') || '')
    .trim()
    .toLowerCase();

  if (!headerBlind || !headerPub || !headerTs || !headerNonce || !headerSig) {
    return { ok: false, status: 401, error: 'Missing X-WD-* authentication headers' };
  }

  // 1. Validate compressed P-256 public key on curve
  if (!isValidP256PublicKey(headerPub)) {
    return { ok: false, status: 401, error: 'Invalid P-256 public key' };
  }

  // 2. Verify blind_id derives deterministically from public key
  const expectedBlind = computeBlindIdFromPublicKey(headerPub);
  if (expectedBlind !== headerBlind) {
    return { ok: false, status: 401, error: 'Blind ID does not match public key' };
  }

  // 3. Timestamp freshness (+/- 5 minutes)
  const now = Date.now();
  const tsNum = Number(headerTs);
  if (!Number.isFinite(tsNum) || Math.abs(now - tsNum) > AUTH_MAX_SKEW_MS) {
    return { ok: false, status: 401, error: 'Request timestamp expired or skewed' };
  }

  // 4. Nonce format check (at least 16 bytes = 32 hex chars)
  if (!/^[0-9a-f]{24,64}$/.test(headerNonce)) {
    return { ok: false, status: 401, error: 'Invalid nonce format' };
  }

  // 5. Read body once & compute SHA-256
  let rawBodyBytes: Uint8Array;
  if (options?.preReadBodyBytes) {
    rawBodyBytes = options.preReadBodyBytes;
  } else if (request.method === 'GET' || request.method === 'HEAD') {
    rawBodyBytes = new Uint8Array(0);
  } else {
    const ab = await request.arrayBuffer();
    rawBodyBytes = new Uint8Array(ab);
  }
  const bodySha = sha256Hex(rawBodyBytes);

  const url = new URL(request.url);
  const pathWithQuery = url.pathname + url.search;
  const canonical = buildCanonicalAuthString({
    method: request.method,
    pathWithQuery,
    bodySha256Hex: bodySha,
    blindId: expectedBlind,
    timestampMs: headerTs,
    nonceHex: headerNonce,
  });

  // 6. Verify P-256 ECDSA signature
  if (!verifyUtf8WithP256(canonical, headerSig, headerPub)) {
    return { ok: false, status: 401, error: 'Invalid P-256 request signature' };
  }

  // 7. Replay protection via primary-key nonce insert
  if (now - _lastNoncePurgeAt > 60_000) {
    _lastNoncePurgeAt = now;
    try {
      await db
        .prepare('DELETE FROM whitedesk_request_nonces WHERE created_at < ?')
        .bind(now - NONCE_RETENTION_MS)
        .run();
    } catch {}
  }

  try {
    await db
      .prepare('INSERT INTO whitedesk_request_nonces (nonce, blind_id, created_at) VALUES (?, ?, ?)')
      .bind(headerNonce, expectedBlind, now)
      .run();
  } catch {
    return { ok: false, status: 401, error: 'Replay detected: nonce already used' };
  }

  // 8. Persist caller's verified public key in directory (written once, then only when it differs)
  try {
    await db
      .prepare(
        `INSERT INTO whitedesk_public_keys (blind_id, pub_key, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(blind_id) DO UPDATE SET pub_key = excluded.pub_key, updated_at = excluded.updated_at
         WHERE whitedesk_public_keys.pub_key <> excluded.pub_key`
      )
      .bind(expectedBlind, headerPub, now)
      .run();
  } catch {}

  // 9. Load authoritative RBAC state from D1 (fail closed with 503 on DB error so transient faults never trigger false role revocation)
  let adminRow: any = null;
  let userRow: any = null;
  try {
    [adminRow, userRow] = await Promise.all([
      db
        .prepare(
          `SELECT white_id, blind_id, enterprise_blind_id, alias, role, unit_id, app_id, is_active, pub_key
           FROM whitedesk_admins
           WHERE (white_id = ? OR blind_id = ?)
           LIMIT 1`
        )
        .bind(expectedBlind, expectedBlind)
        .first<any>(),
      db
        .prepare(
          `SELECT user_blind_id, enterprise_blind_id, unit_id, app_id, alias, status, pub_key
           FROM whitedesk_user_bindings
           WHERE user_blind_id = ?
           LIMIT 1`
        )
        .bind(expectedBlind)
        .first<any>(),
    ]);
  } catch (err) {
    console.error('[securityAuth] RBAC lookup failed:', err);
    return { ok: false, status: 503, error: 'Authority lookup temporarily unavailable' };
  }

  let role: CallerRole = 'none';
  let isActiveAdmin = false;
  let adminEnt: string | null = null;
  let orgId: string | null = null;
  let appId: string | null = null;
  let alias: string | null = null;

  if (adminRow && (adminRow.is_active === 1 || adminRow.is_active === true)) {
    isActiveAdmin = true;
    const rawRole = String(adminRow.role || 'admin').toLowerCase();
    role =
      rawRole === 'founder' || rawRole === 'master'
        ? 'founder'
        : rawRole === 'global_admin'
        ? 'global_admin'
        : 'admin';
    adminEnt = adminRow.enterprise_blind_id ? String(adminRow.enterprise_blind_id) : null;
    orgId = adminRow.unit_id ? String(adminRow.unit_id) : null;
    appId = adminRow.app_id ? String(adminRow.app_id) : null;
    alias = adminRow.alias ? String(adminRow.alias) : null;

    if (!adminRow.pub_key || adminRow.pub_key !== headerPub) {
      try {
        await db
          .prepare('UPDATE whitedesk_admins SET pub_key = ? WHERE white_id = ? OR blind_id = ?')
          .bind(headerPub, expectedBlind, expectedBlind)
          .run();
      } catch {}
    }
  }

  let userEnt: string | null = null;
  let isBlockedUser = false;
  let removedFrom: string | null = null;
  if (userRow) {
    const st = String(userRow.status || '').toLowerCase();
    isBlockedUser = st === 'blocked';
    if (st === 'removed') removedFrom = String(userRow.enterprise_blind_id || '') || null;
    if (!isBlockedUser && (st === 'approved' || st === 'active')) {
      userEnt = userRow.enterprise_blind_id ? String(userRow.enterprise_blind_id) : null;
      if (!isActiveAdmin) {
        role = 'user';
        orgId = userRow.unit_id ? String(userRow.unit_id) : null;
        appId = userRow.app_id ? String(userRow.app_id) : null;
        alias = userRow.alias ? String(userRow.alias) : null;
      }
    }
    if (!userRow.pub_key || userRow.pub_key !== headerPub) {
      try {
        await db
          .prepare('UPDATE whitedesk_user_bindings SET pub_key = ? WHERE user_blind_id = ?')
          .bind(headerPub, expectedBlind)
          .run();
      } catch {}
    }
  }

  let rawBodyText = '';
  if (rawBodyBytes.length > 0 && rawBodyBytes.length <= 2 * 1024 * 1024) {
    try {
      rawBodyText = new TextDecoder().decode(rawBodyBytes);
    } catch {
      rawBodyText = '';
    }
  }

  return {
    ok: true,
    caller: {
      blindId: expectedBlind,
      publicKeyHex: headerPub,
      role,
      adminEnterpriseBlindId: adminEnt,
      userEnterpriseBlindId: userEnt,
      effectiveEnterpriseBlindId: adminEnt || userEnt,
      orgId,
      appId,
      alias,
      isActiveAdmin,
      isBlockedUser,
      removedFromEnterpriseBlindId: removedFrom,
      rawBodyText,
      rawBodyBytes,
    },
  };
}

/* ========================================================================== */
/* UNIFIED SERVER-SIDE ACCESS & INVITE CODE ENGINE (Sections 4.2, 3B, 7.4)    */
/* ========================================================================== */

export type UnifiedCodeType = 'founder' | 'global_admin' | 'admin' | 'user' | 'profile';

export interface CodeSpec {
  type: UnifiedCodeType;
  prefix: string;
  ttlMs: number;
  singleUseOnly: boolean;
}

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const UNIFIED_CODE_SPECS: Record<UnifiedCodeType, CodeSpec> = {
  founder: { type: 'founder', prefix: 'tw_founder_', ttlMs: 24 * HOUR_MS, singleUseOnly: true },
  global_admin: { type: 'global_admin', prefix: 'ga_cosmos_', ttlMs: 24 * HOUR_MS, singleUseOnly: true },
  admin: { type: 'admin', prefix: 'adm_oper_', ttlMs: 12 * DAY_MS, singleUseOnly: true },
  user: { type: 'user', prefix: 'usr_div_', ttlMs: 7 * DAY_MS, singleUseOnly: false },
  profile: { type: 'profile', prefix: 'wd_prof_', ttlMs: 10 * 60 * 1000, singleUseOnly: true },
};

export function hashCodeForStorage(rawCode: string): string {
  return 'sha256:' + sha256Hex(rawCode.trim());
}

export function detectCodeTypeFromPrefix(
  rawCode: string
): { type: UnifiedCodeType; prefix: string } | null {
  const c = rawCode.trim();
  if (c.startsWith('tw_founder_')) return { type: 'founder', prefix: 'tw_founder_' };
  if (c.startsWith('ga_cosmos_')) return { type: 'global_admin', prefix: 'ga_cosmos_' };
  if (c.startsWith('adm_oper_')) return { type: 'admin', prefix: 'adm_oper_' };
  if (c.startsWith('adm_rec_')) return { type: 'admin', prefix: 'adm_rec_' };
  if (c.startsWith('usr_div_')) return { type: 'user', prefix: 'usr_div_' };
  if (c.startsWith('usr_acc_')) return { type: 'user', prefix: 'usr_acc_' };
  if (c.startsWith('wd_prof_')) return { type: 'profile', prefix: 'wd_prof_' };
  return null;
}

export async function purgeExpiredCodesAndPreregs(db: D1Database, now: number = Date.now()): Promise<void> {
  try {
    await db.batch([
      db.prepare('DELETE FROM whitedesk_recovery_hashes WHERE expires_at IS NOT NULL AND expires_at < ?').bind(now),
      db.prepare('DELETE FROM whitedesk_admin_preregistrations WHERE expires_at < ?').bind(now),
    ]);
  } catch {
    try {
      await db
        .prepare('DELETE FROM whitedesk_recovery_hashes WHERE expires_at IS NOT NULL AND expires_at < ?')
        .bind(now)
        .run();
    } catch {}
    try {
      await db.prepare('DELETE FROM whitedesk_admin_preregistrations WHERE expires_at < ?').bind(now).run();
    } catch {}
  }
}

export async function createUnifiedServerCode(params: {
  db: D1Database;
  type: UnifiedCodeType;
  tenantBlindId: string;
  orgId?: string;
  appId?: string;
  categories?: string[];
  invitedAlias?: string;
  maxUses?: number;
  prefixOverride?: 'adm_rec_' | 'usr_acc_';
  targetBlindId?: string | null; // used for wd_prof_ (bound to same identity/role)
  profileRole?: 'founder' | 'global_admin' | 'admin' | 'user';
  createdByBlindId?: string | null;
  wdrunWrapPubKeyHex?: string | null;
}): Promise<{
  rawCode: string;
  codeHash: string;
  prefix: string;
  type: string;
  tenantBlindId: string;
  orgId: string;
  appId: string;
  maxUses: number;
  expiresAt: number;
  createdAt: number;
  preRegId?: string | null;
}> {
  const { db } = params;
  const now = Date.now();
  await purgeExpiredCodesAndPreregs(db, now);

  const spec = UNIFIED_CODE_SPECS[params.type];
  if (!spec) throw new Error('Unsupported code type');

  const prefix = params.prefixOverride || spec.prefix;
  const rawCode = `${prefix}${csprngHex(24)}`; // 48 lowercase hex chars (24 CSPRNG bytes)
  const codeHash = hashCodeForStorage(rawCode);
  const expiresAt = now + spec.ttlMs;
  const maxUses = spec.singleUseOnly
    ? 1
    : Math.max(1, Math.min(10000, Math.floor(Number(params.maxUses || 1))));
  const orgId = (params.orgId || 'default').trim() || 'default';
  const appId = (params.appId || 'whitedesk').trim() || 'whitedesk';
  const categoriesJson = JSON.stringify(
    Array.isArray(params.categories) && params.categories.length > 0 ? params.categories : ['all']
  );

  // Seal a copy exclusively for wdrun's public key (if valid)
  const wrapPub = (params.wdrunWrapPubKeyHex || WDRUN_DEFAULT_CODE_WRAP_PUBKEY || '').trim();
  const wdrunSealed =
    params.type !== 'profile' && isValidP256PublicKey(wrapPub)
      ? sealTextToPublicKey(wrapPub, rawCode)
      : null;

  let preRegId: string | null = null;
  const stmts: D1PreparedStatement[] = [];

  // Pre-registration for invited admin (Section 7.4 / O9: NEVER inserted into whitedesk_admins until claimed!)
  if (params.type === 'admin' && params.invitedAlias && params.invitedAlias.trim()) {
    preRegId = `prereg_${csprngHex(12)}`;
    stmts.push(
      db
        .prepare(
          `INSERT INTO whitedesk_admin_preregistrations (
            pre_reg_id, enterprise_blind_id, alias, unit_id, app_id, categories, expires_at, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          preRegId,
          params.tenantBlindId,
          params.invitedAlias.trim(),
          orgId,
          appId,
          categoriesJson,
          expiresAt,
          params.createdByBlindId || 'system',
          now
        )
    );
  }

  // For wd_prof_, store profileRole inside `type` as `profile:<role>` or keep `type='profile'`
  const storedType =
    params.type === 'profile' ? `profile:${params.profileRole || 'user'}` : params.type;

  stmts.push(
    db
      .prepare(
        `INSERT INTO whitedesk_recovery_hashes (
          hash, code_prefix, type, enterprise_blind_id, unit_id, app_id, categories,
          invited_alias, pre_reg_id, wdrun_sealed_code, target_blind_id,
          used, max_uses, uses_count, expires_at, created_by_blind_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`
      )
      .bind(
        codeHash,
        prefix,
        storedType,
        params.tenantBlindId,
        orgId,
        appId,
        categoriesJson,
        params.invitedAlias ? params.invitedAlias.trim() : null,
        preRegId,
        wdrunSealed,
        params.targetBlindId || null,
        maxUses,
        expiresAt,
        params.createdByBlindId || null,
        now
      )
  );

  await db.batch(stmts);

  return {
    rawCode,
    codeHash,
    prefix,
    type: storedType,
    tenantBlindId: params.tenantBlindId,
    orgId,
    appId,
    maxUses,
    expiresAt,
    createdAt: now,
    preRegId,
  };
}

export function normalizeRawCodeInput(rawInput: string): string {
  let input = String(rawInput || '').trim();
  if (!input) return '';
  const uriHash = input.match(/[?&]hash=([a-zA-Z0-9_\-\.]+)/i);
  if (uriHash && uriHash[1]) {
    input = uriHash[1].trim();
  } else {
    const cmdHash = input.match(/^(?:admin|user|desktop)\s+([a-zA-Z0-9_\-\.]+)/i);
    if (cmdHash && cmdHash[1]) {
      input = cmdHash[1].trim();
    }
  }
  return input;
}

/**
 * Atomic Code Claim Engine (`env.DB.batch`, Section 7.4):
 * - Validates prefix === stored type, non-expired, unused / under max_uses.
 * - Rejects role downgrade WITHOUT spending the code (O6).
 * - For `wd_prof_`: enforces 10-min single-use AND requires caller's `blindId === target_blind_id`
 *   AND checks that caller has NOT been revoked if claiming an admin profile token (Y5).
 * - Uses conditional `claim_tx_id` inside a single `DB.batch` transaction so concurrent double-claims (O8)
 *   grant authority to at most ONE caller.
 * - Replaces old Founder (globally single) or old tenant Global Admin (per-tenant single) by DELETING
 *   the old admin row and flagging their pending `transient_messages` with `needs_reencrypt_for = caller.blindId`.
 */
export async function claimUnifiedServerCode(params: {
  db: D1Database;
  caller: AuthenticatedCaller;
  rawCodeInput: string;
}): Promise<
  | {
      ok: true;
      role: 'founder' | 'global_admin' | 'admin' | 'user';
      enterpriseBlindId: string;
      enterpriseName: string;
      orgId: string;
      appId: string;
      alias: string;
      replacedAdminBlindIds: string[];
    }
  | { ok: false; status: number; errorCode: string; message: string }
> {
  const { db, caller } = params;
  const now = Date.now();
  const cleanCode = normalizeRawCodeInput(params.rawCodeInput);
  if (!cleanCode || cleanCode.length < 12) {
    return { ok: false, status: 400, errorCode: 'INVALID_CODE', message: 'Invalid access code' };
  }

  const detected = detectCodeTypeFromPrefix(cleanCode);
  if (!detected) {
    return { ok: false, status: 404, errorCode: 'CODE_NOT_FOUND', message: 'Code not recognized' };
  }

  const codeHash = hashCodeForStorage(cleanCode);
  const record = await db
    .prepare('SELECT * FROM whitedesk_recovery_hashes WHERE hash = ? LIMIT 1')
    .bind(codeHash)
    .first<any>();

  if (!record) {
    return { ok: false, status: 404, errorCode: 'CODE_NOT_FOUND', message: 'Code not found' };
  }

  // Expiry check before spending
  if (record.expires_at && Number(record.expires_at) < now) {
    await purgeExpiredCodesAndPreregs(db, now);
    return { ok: false, status: 410, errorCode: 'CODE_EXPIRED', message: 'Access code expired' };
  }

  const rawStoredType = String(record.type || '');
  const isProfileCode = rawStoredType.startsWith('profile:');
  const resolvedRole: 'founder' | 'global_admin' | 'admin' | 'user' = isProfileCode
    ? (rawStoredType.split(':')[1] as any) || 'user'
    : (rawStoredType as any);

  // Prefix <-> stored type strict match
  const typeMatches =
    (detected.type === 'profile' && isProfileCode) ||
    (!isProfileCode && detected.type === rawStoredType);
  if (!typeMatches) {
    return { ok: false, status: 400, errorCode: 'CODE_TYPE_MISMATCH', message: 'Code prefix mismatch' };
  }

  if (Number(record.used || 0) === 1 || Number(record.uses_count || 0) >= Number(record.max_uses || 1)) {
    return { ok: false, status: 409, errorCode: 'CODE_ALREADY_USED', message: 'Access code already used' };
  }

  // Profile passkey (`wd_prof_`) strict checks (Y5): must belong to the EXACT same blindId (12-word identity)
  // AND if it was an admin passkey, the admin must still exist & be active in D1 (revoked admin cannot return!)
  if (isProfileCode) {
    const boundBlind = String(record.target_blind_id || '').trim().toLowerCase();
    if (!boundBlind || boundBlind !== caller.blindId) {
      return {
        ok: false,
        status: 403,
        errorCode: 'PROFILE_IDENTITY_MISMATCH',
        message: 'Profile transition code is bound to a different 12-word device identity',
      };
    }
    if (resolvedRole !== 'user') {
      const activeAdm = await db
        .prepare(
          'SELECT role, enterprise_blind_id, is_active FROM whitedesk_admins WHERE (white_id = ? OR blind_id = ?) AND is_active = 1 LIMIT 1'
        )
        .bind(caller.blindId, caller.blindId)
        .first<any>();
      if (!activeAdm || String(activeAdm.role) !== resolvedRole) {
        return {
          ok: false,
          status: 403,
          errorCode: 'PROFILE_ROLE_REVOKED',
          message: 'Admin privileges were revoked; profile token rejected',
        };
      }
    }
  }

  // Resolve target enterprise first so we can check its `allow_role_downgrade` policy
  let targetTenantBlind = String(record.enterprise_blind_id || '').trim();
  let enterpriseName = 'TheWhite Enterprises';
  let allowRoleDowngrade = false;
  if (resolvedRole === 'founder') {
    const founderEnt = await db
      .prepare('SELECT enterprise_blind_id, name, allow_role_downgrade FROM whitedesk_enterprises WHERE is_founder_enterprise = 1 LIMIT 1')
      .first<any>();
    targetTenantBlind = founderEnt?.enterprise_blind_id
      ? String(founderEnt.enterprise_blind_id)
      : targetTenantBlind || 'blind_thewhite_root';
    enterpriseName = founderEnt?.name ? String(founderEnt.name) : 'TheWhite Enterprises';
    allowRoleDowngrade = Number(founderEnt?.allow_role_downgrade || 0) === 1;
  } else {
    const entRow = await db
      .prepare('SELECT enterprise_blind_id, name, allow_role_downgrade FROM whitedesk_enterprises WHERE enterprise_blind_id = ? LIMIT 1')
      .bind(targetTenantBlind)
      .first<any>();
    if (!entRow) {
      return { ok: false, status: 404, errorCode: 'TENANT_NOT_FOUND', message: 'Enterprise not found' };
    }
    enterpriseName = String(entRow.name || 'Enterprise');
    allowRoleDowngrade = Number(entRow.allow_role_downgrade || 0) === 1;
  }

  // Prevent role downgrade WITHOUT spending code (O6), unless explicitly enabled for this enterprise via wdrun
  const currentRank = caller.isActiveAdmin ? roleRank(caller.role) : -1;
  const targetRank = roleRank(resolvedRole);
  if (currentRank > targetRank && !allowRoleDowngrade) {
    return {
      ok: false,
      status: 409,
      errorCode: 'ROLE_DOWNGRADE_BLOCKED',
      message: 'Higher privilege active; lower-privilege code was not consumed',
    };
  }

  // Determine alias & org/app/categories (checking pre-registration if present)
  let orgId = String(record.unit_id || 'default');
  let appId = String(record.app_id || 'all');
  let categoriesJson =
    typeof record.categories === 'string'
      ? record.categories
      : JSON.stringify(record.categories || ['all']);
  let resolvedAlias = record.invited_alias ? String(record.invited_alias).trim() : '';

  if (record.pre_reg_id) {
    const pre = await db
      .prepare('SELECT * FROM whitedesk_admin_preregistrations WHERE pre_reg_id = ? LIMIT 1')
      .bind(String(record.pre_reg_id))
      .first<any>();
    if (pre) {
      if (!resolvedAlias && pre.alias) resolvedAlias = String(pre.alias);
      if (pre.unit_id) orgId = String(pre.unit_id);
      if (pre.app_id) appId = String(pre.app_id);
      if (pre.categories) categoriesJson = String(pre.categories);
    }
  }

  // No auto-generated display names: alias stays empty unless the person (or inviter) typed one.
  if (!resolvedAlias && resolvedRole === 'user') {
    resolvedAlias = caller.alias || '';
  }

  // Find old admin(s) to be replaced on Founder or Global Admin claim
  const replacedAdminBlindIds: string[] = [];
  if (resolvedRole === 'founder') {
    const { results } = await db
      .prepare(`SELECT white_id, blind_id FROM whitedesk_admins WHERE role IN ('founder', 'master')`)
      .all<any>();
    for (const r of results || []) {
      const bid = String(r.blind_id || r.white_id || '').trim().toLowerCase();
      if (bid && bid !== caller.blindId) replacedAdminBlindIds.push(bid);
    }
  } else if (resolvedRole === 'global_admin') {
    const { results } = await db
      .prepare(
        `SELECT white_id, blind_id FROM whitedesk_admins WHERE enterprise_blind_id = ? AND role = 'global_admin'`
      )
      .bind(targetTenantBlind)
      .all<any>();
    for (const r of results || []) {
      const bid = String(r.blind_id || r.white_id || '').trim().toLowerCase();
      if (bid && bid !== caller.blindId) replacedAdminBlindIds.push(bid);
    }
  }

  // Atomic D1 batch claim with conditional claim_tx_id (prevents race condition O8!)
  const claimTxId = `tx_${csprngHex(16)}`;
  const batchStmts: D1PreparedStatement[] = [];

  // Statement 0: Atomically consume one use and stamp claim_tx_id ONLY IF still valid & unexhausted
  batchStmts.push(
    db
      .prepare(
        `UPDATE whitedesk_recovery_hashes
         SET uses_count = uses_count + 1,
             used = CASE WHEN (uses_count + 1) >= max_uses THEN 1 ELSE 0 END,
             used_at = ?,
             used_by_blind_id = ?,
             claim_tx_id = ?
         WHERE hash = ?
           AND used = 0
           AND uses_count < max_uses
           AND (expires_at IS NULL OR expires_at >= ?)`
      )
      .bind(now, caller.blindId, claimTxId, codeHash, now)
  );

  const txGuardSubquery = `EXISTS (SELECT 1 FROM whitedesk_recovery_hashes WHERE hash = ? AND claim_tx_id = ?)`;

  if (resolvedRole === 'founder' || resolvedRole === 'global_admin' || resolvedRole === 'admin') {
    if (resolvedRole === 'founder') {
      batchStmts.push(
        db
          .prepare(
            `DELETE FROM whitedesk_admins
             WHERE role IN ('founder', 'master')
               AND white_id != ?
               AND COALESCE(blind_id, '') != ?
               AND ${txGuardSubquery}`
          )
          .bind(caller.blindId, caller.blindId, codeHash, claimTxId)
      );
    } else if (resolvedRole === 'global_admin') {
      batchStmts.push(
        db
          .prepare(
            `DELETE FROM whitedesk_admins
             WHERE enterprise_blind_id = ?
               AND role = 'global_admin'
               AND white_id != ?
               AND COALESCE(blind_id, '') != ?
               AND ${txGuardSubquery}`
          )
          .bind(targetTenantBlind, caller.blindId, caller.blindId, codeHash, claimTxId)
      );
    }

    // Flag any pending messages addressed to the replaced admin(s) for sender re-encryption (Section 7.4)
    for (const oldBlind of replacedAdminBlindIds) {
      batchStmts.push(
        db
          .prepare(
            `UPDATE transient_messages
             SET needs_reencrypt_for = ?
             WHERE recipient_blind_id = ?
               AND ${txGuardSubquery}`
          )
          .bind(caller.blindId, oldBlind, codeHash, claimTxId)
      );
    }

    // Insert/update the newly claimed admin ONLY IF Statement 0 won the race
    batchStmts.push(
      db
        .prepare(
          `INSERT INTO whitedesk_admins (
            white_id, blind_id, enterprise_blind_id, alias, role, pub_key,
            unit_id, app_id, categories, is_active, date_time, created_at, snooze_until
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?
          WHERE ${txGuardSubquery}
          ON CONFLICT(white_id) DO UPDATE SET
            blind_id = excluded.blind_id,
            enterprise_blind_id = excluded.enterprise_blind_id,
            alias = COALESCE(NULLIF(whitedesk_admins.alias, ''), excluded.alias),
            role = excluded.role,
            pub_key = excluded.pub_key,
            unit_id = excluded.unit_id,
            app_id = excluded.app_id,
            categories = excluded.categories,
            is_active = 1,
            date_time = excluded.date_time`
        )
        .bind(
          caller.blindId,
          caller.blindId,
          targetTenantBlind,
          resolvedAlias,
          resolvedRole,
          caller.publicKeyHex,
          orgId,
          appId,
          categoriesJson,
          now,
          now,
          resolvedRole === 'founder' ? NO_LIMIT : 0, // the Founder joins the ticket round only when he turns himself on
          codeHash,
          claimTxId
        )
    );

    if (record.pre_reg_id) {
      batchStmts.push(
        db
          .prepare(
            `DELETE FROM whitedesk_admin_preregistrations
             WHERE pre_reg_id = ? AND ${txGuardSubquery}`
          )
          .bind(String(record.pre_reg_id), codeHash, claimTxId)
      );
    }
  } else {
    // If an active admin/founder explicitly downgraded to 'user' on a downgrade-enabled enterprise, drop their old admin row
    if (caller.isActiveAdmin && allowRoleDowngrade) {
      batchStmts.push(
        db
          .prepare(
            `DELETE FROM whitedesk_admins
             WHERE (white_id = ? OR blind_id = ?) AND ${txGuardSubquery}`
          )
          .bind(caller.blindId, caller.blindId, codeHash, claimTxId)
      );
    }
    // User binding
    batchStmts.push(
      db
        .prepare(
          `INSERT INTO whitedesk_user_bindings (
            user_blind_id, pub_key, enterprise_blind_id, unit_id, app_id, alias, status, created_at
          )
          SELECT ?, ?, ?, ?, ?, ?, 'approved', ?
          WHERE ${txGuardSubquery}
          ON CONFLICT(user_blind_id) DO UPDATE SET
            pub_key = excluded.pub_key,
            enterprise_blind_id = excluded.enterprise_blind_id,
            unit_id = excluded.unit_id,
            app_id = excluded.app_id,
            status = 'approved'`
        )
        .bind(
          caller.blindId,
          caller.publicKeyHex,
          targetTenantBlind,
          orgId,
          appId,
          resolvedAlias,
          now,
          codeHash,
          claimTxId
        )
    );
  }

  // Cleanup fully consumed single-use/exhausted hash row at end of batch if desired, EXCEPT verify winner first:
  const batchResults = await db.batch(batchStmts);
  const firstChanges = Number((batchResults?.[0] as any)?.meta?.changes ?? 0);
  if (firstChanges === 0) {
    return {
      ok: false,
      status: 409,
      errorCode: 'CODE_ALREADY_USED',
      message: 'Code was already claimed by another request',
    };
  }

  // Delete exhausted code row so used codes never linger
  try {
    await db
      .prepare('DELETE FROM whitedesk_recovery_hashes WHERE hash = ? AND used = 1')
      .bind(codeHash)
      .run();
  } catch {}

  return {
    ok: true,
    role: resolvedRole,
    enterpriseBlindId: targetTenantBlind,
    enterpriseName,
    orgId,
    appId,
    alias: resolvedAlias,
    replacedAdminBlindIds,
  };
}
