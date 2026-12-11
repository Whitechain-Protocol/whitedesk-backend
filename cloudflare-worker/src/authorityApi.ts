/**
 * WhiteDesk Sovereign Authority, Provisioning & Station REST API Router
 * ---------------------------------------------------------------------------
 * Replaces `/api/d1/query` completely (K1 / B7 / Aşama 2).
 * Every client call is authenticated via P-256 ECDSA (`authenticateSignedRequest`)
 * and authorized strictly against D1 role & tenant boundaries.
 */

import {
  AuthenticatedCaller,
  authenticateSignedRequest,
  canCallerAccessTenant,
  canCallerManageTenant,
  checkEndpointRateLimit,
  checkEnterpriseCreateRateLimit,
  claimUnifiedServerCode,
  createUnifiedServerCode,
  hashCodeForStorage,
  isValidP256PublicKey,
  computeBlindIdFromPublicKey,
  normalizeOrDeriveBlindId,
  purgeExpiredCodesAndPreregs,
  csprngHex,
  UnifiedCodeType,
  verifyUtf8WithP256,
  buildAdminAuthorityCanonicalString,
  MAX_JSON_BODY_BYTES,
} from './securityAuth';
import { getRootEnterpriseId } from './relayScope';
import type { AuthorityChange } from './authorityNotice';
import { countHarvestWork } from './harvestApi';
import { listGlobalAdminIds, listReencryptSenders, removeUserFromEnterprise } from './enterpriseMembership';

function jsonRes(
  payload: Record<string, any>,
  status: number = 200,
  corsHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
}

function parseJsonBodyStrict(rawText: string): { ok: true; data: any } | { ok: false } {
  if (!rawText || !rawText.trim()) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(rawText);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false };
  }
}

/** Enterprise of a list request. Founder's `all` means TheWhite: customer data is not listed across enterprises. */
function resolveListEnterprise(caller: AuthenticatedCaller, requested: string | null): string {
  const clean = String(requested || caller.effectiveEnterpriseBlindId || '').trim();
  if (clean === 'all' && caller.isActiveAdmin && caller.role === 'founder') {
    return String(caller.adminEnterpriseBlindId || '');
  }
  return clean;
}

export async function handleAuthorityAndStationRoutes(params: {
  request: Request;
  url: URL;
  db: D1Database;
  corsHeaders: Record<string, string>;
  isAdminSecretValid: boolean;
  wdrunWrapPubKeyHex?: string | null;
  /** Called after a role or membership change was written; the caller sends the silent signal */
  onAuthorityChanged?: (change: AuthorityChange) => void;
  /** Called with the raw R2 key fields of deleted relay rows */
  burnAttachments?: (rawKeys: string[]) => Promise<void>;
}): Promise<Response | null> {
  const { request, url, db, corsHeaders, isAdminSecretValid, wdrunWrapPubKeyHex, onAuthorityChanged, burnAttachments } = params;
  const path = url.pathname;
  const method = request.method;

  const isHandledRoute =
    path.startsWith('/api/auth/') ||
    path.startsWith('/api/codes/') ||
    path.startsWith('/api/enterprises/') ||
    path.startsWith('/api/station/') ||
    path.startsWith('/api/license/') ||
    path.startsWith('/api/keys/') ||
    path.startsWith('/api/tickets/ratings');

  if (!isHandledRoute) return null;

  // Public read-only license plans catalog (zero tenant data)
  if (method === 'GET' && path === '/api/license/plans') {
    const { results } = await db
      .prepare(
        `SELECT id, name, tier_level, monthly_price, annual_price, features,
                grace_period, grace_period_warning_interval, file_transfer_limit,
                no_attachment_limit, is_active, created_at
         FROM whitedesk_license_plans
         WHERE is_active = 1
         ORDER BY tier_level ASC`
      )
      .all<any>();
    return jsonRes({ success: true, plans: results || [] }, 200, corsHeaders);
  }

  // `wdrun` / `wd.js` Admin-Secret Routes for Unified Code Creation / Listing / Revocation / Root Cert Signing
  if (isAdminSecretValid && path.startsWith('/api/codes/')) {
    if (method === 'POST' && path === '/api/codes/create') {
      const body = (await request.json().catch(() => ({}))) as any;
      const type = String(body.type || 'admin') as UnifiedCodeType;
      if (!['founder', 'global_admin', 'admin', 'user'].includes(type)) {
        return jsonRes({ success: false, error: 'Invalid code type' }, 400, corsHeaders);
      }
      let tenantBlindId = String(body.enterprise_blind_id || body.tenant_blind_id || body.tenantBlindId || '').trim(); // tenant_blind_id: legacy clients
      if (type === 'founder' && !tenantBlindId) {
        const fEnt = await db
          .prepare('SELECT enterprise_blind_id FROM whitedesk_enterprises WHERE is_founder_enterprise = 1 LIMIT 1')
          .first<any>();
        tenantBlindId = fEnt?.enterprise_blind_id ? String(fEnt.enterprise_blind_id) : 'blind_thewhite_root';
      }
      if (!tenantBlindId) {
        return jsonRes({ success: false, error: 'enterprise_blind_id is required' }, 400, corsHeaders);
      }

      const created = await createUnifiedServerCode({
        db,
        type,
        tenantBlindId,
        orgId: body.unit_id || body.org_id || body.orgId || 'default',
        appId: body.app_id || body.appId || 'whitedesk',
        categories: Array.isArray(body.categories) ? body.categories : ['all'],
        invitedAlias: body.invited_alias || body.alias || undefined,
        maxUses: body.max_uses ?? body.maxUses ?? 1,
        prefixOverride: body.prefix_override || undefined,
        createdByBlindId: 'wdrun_console',
        wdrunWrapPubKeyHex: body.wdrun_wrap_pubkey || wdrunWrapPubKeyHex,
      });
      return jsonRes({ success: true, code: created.rawCode, ...created }, 200, corsHeaders);
    }

    if (method === 'GET' && path === '/api/codes/list') {
      await purgeExpiredCodesAndPreregs(db);
      const tenantFilter = (url.searchParams.get('enterprise_blind_id') || url.searchParams.get('tenant_blind_id') || '').trim();
      const typeFilter = (url.searchParams.get('type') || '').trim();
      let q = `SELECT hash, code_prefix, type, enterprise_blind_id, unit_id, app_id, categories,
                      invited_alias, pre_reg_id, wdrun_sealed_code, used, used_at, used_by_blind_id,
                      max_uses, uses_count, expires_at, created_at
               FROM whitedesk_recovery_hashes
               WHERE used = 0 AND type NOT LIKE 'profile:%'`;
      const binds: any[] = [];
      if (tenantFilter) {
        q += ' AND enterprise_blind_id = ?';
        binds.push(tenantFilter);
      }
      if (typeFilter) {
        q += ' AND type = ?';
        binds.push(typeFilter);
      }
      q += ' ORDER BY created_at DESC LIMIT 100';
      const { results } = await db.prepare(q).bind(...binds).all<any>();
      return jsonRes({ success: true, codes: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST' && path === '/api/codes/revoke') {
      const body = (await request.json().catch(() => ({}))) as any;
      const codeHash = body.code_hash
        ? String(body.code_hash).trim()
        : body.raw_code
        ? hashCodeForStorage(String(body.raw_code))
        : '';
      if (!codeHash) {
        return jsonRes({ success: false, error: 'code_hash or raw_code required' }, 400, corsHeaders);
      }
      const existing = await db
        .prepare('SELECT pre_reg_id FROM whitedesk_recovery_hashes WHERE hash = ? LIMIT 1')
        .bind(codeHash)
        .first<any>();
      if (existing?.pre_reg_id) {
        await db
          .prepare('DELETE FROM whitedesk_admin_preregistrations WHERE pre_reg_id = ?')
          .bind(String(existing.pre_reg_id))
          .run();
      }
      await db.prepare('DELETE FROM whitedesk_recovery_hashes WHERE hash = ?').bind(codeHash).run();
      return jsonRes({ success: true }, 200, corsHeaders);
    }
  }

  // `wdrun` Root Authority Certificate Stamp Endpoint (`X-Admin-Secret`)
  if (isAdminSecretValid && method === 'POST' && path === '/api/station/admins/sign-cert') {
    const body = (await request.json().catch(() => ({}))) as any;
    const targetBlind = String(body.blind_id || '').trim().toLowerCase();
    const authoritySig = String(body.authority_sig || '').trim().toLowerCase();
    const signedByPub = String(body.signed_by_pub_key || '').trim().toLowerCase();
    const signedByBlind = String(body.signed_by_blind_id || 'wdrun_root').trim().toLowerCase();
    const signedAt = Number(body.signed_at || 0);
    if (!targetBlind || !authoritySig || !signedByPub || !signedAt) {
      return jsonRes({ success: false, error: 'Missing certificate fields' }, 400, corsHeaders);
    }
    await db
      .prepare(
        `UPDATE whitedesk_admins
         SET authority_sig = ?, signed_by_pub_key = ?, signed_by_blind_id = ?, signed_at = ?
         WHERE white_id = ? OR blind_id = ?`
      )
      .bind(authoritySig, signedByPub, signedByBlind, signedAt, targetBlind, targetBlind)
      .run();
    return jsonRes({ success: true }, 200, corsHeaders);
  }

  // `wdrun` writes roles and memberships with SQL; this sends the silent signal for them (`X-Admin-Secret`)
  if (isAdminSecretValid && method === 'POST' && path === '/api/station/notify-authority') {
    const body = (await request.json().catch(() => ({}))) as any;
    const people = (Array.isArray(body.blind_ids) ? body.blind_ids : []).map((id: unknown) => String(id));
    if (people.length === 0) return jsonRes({ success: false, error: 'blind_ids required' }, 400, corsHeaders);
    onAuthorityChanged?.({ enterpriseId: String(body.enterprise_blind_id || ''), people });
    return jsonRes({ success: true }, 200, corsHeaders);
  }

  // Enforce 1 MB payload size cap on JSON authority/station routes (413 Payload Too Large)
  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (declaredLen > MAX_JSON_BODY_BYTES) {
    return jsonRes({ success: false, error: 'Payload too large' }, 413, corsHeaders);
  }

  // All other calls require P-256 ECDSA signed authentication!
  const auth = await authenticateSignedRequest(request, db);
  if (!auth.ok) {
    return jsonRes({ success: false, error: auth.error }, auth.status, corsHeaders);
  }
  const caller: AuthenticatedCaller = auth.caller;
  if (caller.rawBodyBytes.byteLength > MAX_JSON_BODY_BYTES) {
    return jsonRes({ success: false, error: 'Payload too large' }, 413, corsHeaders);
  }
  const parsedBody = parseJsonBodyStrict(caller.rawBodyText);
  if (!parsedBody.ok) {
    return jsonRes({ success: false, error: 'Invalid JSON payload' }, 400, corsHeaders);
  }
  const body = parsedBody.data;

  // =========================================================================
  // 1. `/api/auth/me` & `/api/auth/alias` & `/api/keys/lookup`
  // =========================================================================
  if (method === 'GET' && path === '/api/auth/me') {
    let adminEnterpriseName: string | null = null;
    let adminOrgPub: string | null = null;
    let userEnterpriseName: string | null = null;
    let userOrgPub: string | null = null;

    if (caller.adminEnterpriseBlindId) {
      const ent = await db
        .prepare('SELECT name, org_pub FROM whitedesk_enterprises WHERE enterprise_blind_id = ? LIMIT 1')
        .bind(caller.adminEnterpriseBlindId)
        .first<any>();
      adminEnterpriseName = ent?.name ? String(ent.name) : null;
      adminOrgPub = ent?.org_pub ? String(ent.org_pub) : null;
    }
    if (caller.userEnterpriseBlindId) {
      const ent = await db
        .prepare('SELECT name, org_pub FROM whitedesk_enterprises WHERE enterprise_blind_id = ? LIMIT 1')
        .bind(caller.userEnterpriseBlindId)
        .first<any>();
      userEnterpriseName = ent?.name ? String(ent.name) : null;
      userOrgPub = ent?.org_pub ? String(ent.org_pub) : null;
    }

    const ownEnterprise = caller.adminEnterpriseBlindId || caller.userEnterpriseBlindId;
    const unit =
      ownEnterprise && caller.orgId
        ? await db
            .prepare('SELECT name FROM whitedesk_units WHERE enterprise_blind_id = ? AND unit_id = ? LIMIT 1')
            .bind(ownEnterprise, caller.orgId)
            .first<any>()
        : null;

    // Check if any pending sent messages from this caller need re-encryption to a rotated admin
    const { results: reencryptRows } = await db
      .prepare(
        `SELECT tm.id, tm.ticket_id, tm.needs_reencrypt_for, pk.pub_key AS new_recipient_pub_key
         FROM transient_messages tm
         LEFT JOIN whitedesk_public_keys pk ON tm.needs_reencrypt_for = pk.blind_id
         WHERE tm.sender_blind_id = ? AND tm.needs_reencrypt_for IS NOT NULL
         LIMIT 50`
      )
      .bind(caller.blindId)
      .all<any>()
      .catch(() => ({ results: [] }));

    return jsonRes(
      {
        success: true,
        blind_id: caller.blindId,
        public_key: caller.publicKeyHex,
        role: caller.isActiveAdmin ? caller.role : 'none',
        user_bound: Boolean(caller.userEnterpriseBlindId && !caller.isBlockedUser),
        is_blocked: caller.isBlockedUser,
        // The phone erases this enterprise and its tickets, unless it is still an admin there
        removed_from_enterprise:
          caller.removedFromEnterpriseBlindId !== caller.adminEnterpriseBlindId
            ? caller.removedFromEnterpriseBlindId
            : null,
        alias: caller.alias,
        unit_id: caller.orgId,
        unit_name: unit?.name ? String(unit.name) : null,
        app_id: caller.appId,
        admin_enterprise: caller.adminEnterpriseBlindId
          ? {
              enterprise_blind_id: caller.adminEnterpriseBlindId,
              name: adminEnterpriseName,
              org_pub: adminOrgPub,
              unit_id: caller.orgId || 'all',
            }
          : null,
        user_enterprise: caller.userEnterpriseBlindId
          ? {
              enterprise_blind_id: caller.userEnterpriseBlindId,
              name: userEnterpriseName,
              org_pub: userOrgPub,
              unit_id: caller.orgId || 'default',
            }
          : null,
        reencrypt_requests: reencryptRows || [],
        // Data harvest: orders this phone must answer, packages this Global Admin can collect
        harvest: await countHarvestWork(db, caller.blindId),
      },
      200,
      corsHeaders
    );
  }

  if (method === 'POST' && path === '/api/auth/alias') {
    const cleanAlias = String(body.alias || '').trim().slice(0, 64);
    // An empty name removes it
    if (typeof body.alias !== 'string') return jsonRes({ success: false, error: 'Alias required' }, 400, corsHeaders);
    if (caller.isActiveAdmin) {
      await db
        .prepare('UPDATE whitedesk_admins SET alias = ?, is_custom_alias = ? WHERE white_id = ? OR blind_id = ?')
        .bind(cleanAlias, cleanAlias ? 1 : 0, caller.blindId, caller.blindId)
        .run();
    }
    if (caller.userEnterpriseBlindId) {
      await db
        .prepare('UPDATE whitedesk_user_bindings SET alias = ? WHERE user_blind_id = ?')
        .bind(cleanAlias, caller.blindId)
        .run();
    }
    return jsonRes({ success: true, alias: cleanAlias }, 200, corsHeaders);
  }

  if (method === 'POST' && path === '/api/auth/join-org') {
    if (!checkEndpointRateLimit(`join_org:${caller.blindId}`, 10, 60_000)) {
      return jsonRes({ success: false, error: 'Too many join requests' }, 429, corsHeaders);
    }
    const searchInput = String(body.org_key || '').trim();
    if (!searchInput) return jsonRes({ success: false, error: 'org_key required' }, 400, corsHeaders);
    const ent = await db
      .prepare(
        'SELECT enterprise_blind_id, name, org_pub FROM whitedesk_enterprises WHERE enterprise_blind_id = ? OR org_pub = ? LIMIT 1'
      )
      .bind(searchInput, searchInput)
      .first<any>();
    if (!ent) {
      return jsonRes({ success: false, errorCode: 'ORG_NOT_FOUND', error: 'Organization not found' }, 404, corsHeaders);
    }
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO whitedesk_approvals (
          type, enterprise_blind_id, enterprise_name, candidate_white_id, candidate_blind_id, candidate_pub_key, status, requested_at
        ) VALUES ('user', ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .bind(ent.enterprise_blind_id, ent.name, caller.blindId, caller.blindId, caller.publicKeyHex, now)
      .run();
    return jsonRes(
      {
        success: true,
        enterprise_blind_id: ent.enterprise_blind_id,
        enterprise_name: ent.name,
        org_pub: ent.org_pub || '',
      },
      200,
      corsHeaders
    );
  }

  if (method === 'GET' && path === '/api/keys/lookup') {
    const targetBlind = String(url.searchParams.get('blind_id') || '').trim().toLowerCase();
    if (!targetBlind) return jsonRes({ success: false, error: 'blind_id required' }, 400, corsHeaders);

    // Verify caller shares an enterprise with target (or target is an admin of caller's enterprise, or caller is Founder)
    const [pkRow, admRow, usrRow] = await Promise.all([
      db.prepare('SELECT pub_key FROM whitedesk_public_keys WHERE blind_id = ? LIMIT 1').bind(targetBlind).first<any>(),
      db
        .prepare(
          `SELECT enterprise_blind_id, role, pub_key, authority_sig, signed_by_blind_id, signed_by_pub_key, signed_at
           FROM whitedesk_admins WHERE (white_id = ? OR blind_id = ?) AND is_active = 1 LIMIT 1`
        )
        .bind(targetBlind, targetBlind)
        .first<any>(),
      db
        .prepare('SELECT enterprise_blind_id, pub_key FROM whitedesk_user_bindings WHERE user_blind_id = ? LIMIT 1')
        .bind(targetBlind)
        .first<any>(),
    ]);

    const resolvedPub = admRow?.pub_key || usrRow?.pub_key || pkRow?.pub_key || null;
    if (!resolvedPub || !isValidP256PublicKey(resolvedPub)) {
      return jsonRes({ success: false, error: 'Public key not registered yet' }, 404, corsHeaders);
    }
    if (computeBlindIdFromPublicKey(resolvedPub) !== targetBlind) {
      return jsonRes({ success: false, error: 'Stored public key failed blind_id verification' }, 409, corsHeaders);
    }

    const targetEnt = admRow?.enterprise_blind_id || usrRow?.enterprise_blind_id || null;
    const isRootTarget = admRow?.role === 'founder';
    if (
      caller.role !== 'founder' &&
      !isRootTarget &&
      targetBlind !== caller.blindId &&
      targetEnt &&
      !canCallerAccessTenant(caller, targetEnt, false) &&
      // TheWhite support staff answer the Global Admins of customer enterprises
      !(
        caller.isActiveAdmin &&
        admRow?.role === 'global_admin' &&
        caller.adminEnterpriseBlindId === (await getRootEnterpriseId(db))
      )
    ) {
      return jsonRes({ success: false, error: 'Cross-tenant key lookup denied' }, 403, corsHeaders);
    }

    return jsonRes(
      {
        success: true,
        blind_id: targetBlind,
        public_key: resolvedPub,
        admin_cert: admRow
          ? {
              role: admRow.role,
              enterprise_blind_id: admRow.enterprise_blind_id,
              authority_sig: admRow.authority_sig || null,
              signed_by_blind_id: admRow.signed_by_blind_id || null,
              signed_by_pub_key: admRow.signed_by_pub_key || null,
              signed_at: admRow.signed_at || null,
            }
          : null,
      },
      200,
      corsHeaders
    );
  }

  // =========================================================================
  // 2. UNIFIED CODES (`/api/codes/claim`, `/api/codes/create`, `/api/codes/profile`)
  // =========================================================================
  if (method === 'POST' && path === '/api/codes/claim') {
    if (!checkEndpointRateLimit(`claim_code:${caller.blindId}`, 10, 60_000)) {
      return jsonRes({ success: false, error: 'Too many code claim attempts' }, 429, corsHeaders);
    }
    const rawCode = String(body.code || body.hash || '');
    const res = await claimUnifiedServerCode({ db, caller, rawCodeInput: rawCode });
    if (!res.ok) {
      return jsonRes(
        { success: false, errorCode: res.errorCode, error: res.message },
        res.status,
        corsHeaders
      );
    }
    if (res.replacedAdminBlindIds.length > 0) {
      onAuthorityChanged?.({
        enterpriseId: res.enterpriseBlindId,
        people: res.replacedAdminBlindIds,
        reencryptSenders: await listReencryptSenders(db, res.replacedAdminBlindIds, caller.blindId),
      });
    }
    return jsonRes(
      {
        success: true,
        role: res.role,
        enterprise_blind_id: res.enterpriseBlindId,
        enterprise_name: res.enterpriseName,
        unit_id: res.orgId,
        app_id: res.appId,
        alias: res.alias,
        blind_id: caller.blindId,
        replaced_admins: res.replacedAdminBlindIds,
      },
      200,
      corsHeaders
    );
  }

  if (method === 'POST' && path === '/api/codes/create') {
    const type = String(body.type || '') as UnifiedCodeType;
    const tenantBlindId = String(
      body.enterprise_blind_id || body.tenant_blind_id || caller.adminEnterpriseBlindId || ''
    ).trim();

    if (type === 'founder') {
      return jsonRes(
        { success: false, error: 'Founder codes can only be generated from local wdrun' },
        403,
        corsHeaders
      );
    }
    if (type === 'global_admin') {
      if (!(caller.isActiveAdmin && caller.role === 'founder')) {
        return jsonRes(
          { success: false, error: 'Only Founder can generate Global Admin codes' },
          403,
          corsHeaders
        );
      }
    } else if (type === 'admin' || type === 'user') {
      // Issuing codes is the one authority Founder has for customer enterprises
      const isFounderIssuer = caller.isActiveAdmin && caller.role === 'founder';
      if (!isFounderIssuer && !canCallerManageTenant(caller, tenantBlindId)) {
        return jsonRes(
          { success: false, error: 'Forbidden: Global Admin or Founder of this enterprise required' },
          403,
          corsHeaders
        );
      }
    } else {
      return jsonRes({ success: false, error: 'Unsupported code type' }, 400, corsHeaders);
    }

    if (!tenantBlindId) {
      return jsonRes({ success: false, error: 'enterprise_blind_id required' }, 400, corsHeaders);
    }

    const created = await createUnifiedServerCode({
      db,
      type,
      tenantBlindId,
      orgId: body.unit_id || body.org_id || 'default',
      appId: body.app_id || 'whitedesk',
      categories: Array.isArray(body.categories) ? body.categories : ['all'],
      invitedAlias: body.invited_alias || body.alias || undefined,
      maxUses: body.max_uses ?? 1,
      createdByBlindId: caller.blindId,
      wdrunWrapPubKeyHex,
    });

    return jsonRes({ success: true, hash: created.rawCode, code: created.rawCode, ...created }, 200, corsHeaders);
  }

  // 10-minute single-use same-identity profile transition code (`wd_prof_`)
  if (method === 'POST' && path === '/api/codes/profile') {
    const activeRole: 'founder' | 'global_admin' | 'admin' | 'user' = caller.isActiveAdmin
      ? (caller.role as any)
      : 'user';
    const tenantBlindId =
      caller.effectiveEnterpriseBlindId ||
      (activeRole === 'founder' ? 'blind_thewhite_root' : '');
    if (!tenantBlindId) {
      return jsonRes({ success: false, error: 'No active enterprise session to export' }, 400, corsHeaders);
    }
    const created = await createUnifiedServerCode({
      db,
      type: 'profile',
      profileRole: activeRole,
      tenantBlindId,
      orgId: caller.orgId || 'default',
      appId: caller.appId || 'whitedesk',
      targetBlindId: caller.blindId,
      createdByBlindId: caller.blindId,
      wdrunWrapPubKeyHex: null,
    });
    return jsonRes(
      {
        success: true,
        passkey: created.rawCode,
        expires_at: created.expiresAt,
        max_uses: 1,
      },
      200,
      corsHeaders
    );
  }

  // =========================================================================
  // 3. ENTERPRISE CREATION, LISTING & CONFIGURATION (`/api/enterprises/*`)
  // =========================================================================
  if (method === 'POST' && path === '/api/enterprises/create') {
    const cleanName = String(body.name || body.tenantName || '').trim().slice(0, 120);
    if (!cleanName) {
      return jsonRes({ success: false, error: 'Company name is required' }, 400, corsHeaders);
    }
    if (!checkEnterpriseCreateRateLimit(caller.blindId)) {
      return jsonRes({ success: false, error: 'Too many enterprise creation attempts' }, 429, corsHeaders);
    }

    const now = Date.now();
    const enterpriseBlindId = `ent_${csprngHex(12)}`;
    const trialExpiresAt = now + 7 * 24 * 3600 * 1000;
    const fieldsJson = Array.isArray(body.custom_fields) ? JSON.stringify(body.custom_fields) : '[]';
    const catalogJson = Array.isArray(body.catalog) ? JSON.stringify(body.catalog) : '[]';
    const gaAlias = String(body.alias || '').trim().slice(0, 64);
    const defaultOrgId = `merkez_${enterpriseBlindId.slice(-6)}`;

    // Verify optional self-signed authority cert from creator's own P-256 key
    let certSig: string | null = null;
    let certSignedAt: number | null = null;
    if (body.authority_sig && body.signed_at) {
      const canonical = buildAdminAuthorityCanonicalString({
        blindId: caller.blindId,
        publicKeyHex: caller.publicKeyHex,
        role: 'global_admin',
        enterpriseBlindId,
        signedAt: Number(body.signed_at),
      });
      if (verifyUtf8WithP256(canonical, String(body.authority_sig), caller.publicKeyHex)) {
        certSig = String(body.authority_sig);
        certSignedAt = Number(body.signed_at);
      }
    }

    await db.batch([
      db
        .prepare(
          `INSERT INTO whitedesk_enterprises (
            enterprise_blind_id, name, org_pub, is_founder_enterprise,
            custom_fields, catalog, plan_id, billing_cycle,
            subscription_start_at, subscription_end_at, created_at
          ) VALUES (?, ?, ?, 0, ?, ?, 'trial', 'monthly', ?, ?, ?)`
        )
        .bind(
          enterpriseBlindId,
          cleanName,
          caller.publicKeyHex,
          fieldsJson,
          catalogJson,
          new Date(now).toISOString(),
          new Date(trialExpiresAt).toISOString(),
          now
        ),
      db
        .prepare(
          `INSERT INTO whitedesk_units (unit_id, enterprise_blind_id, name, created_by, created_at)
           VALUES (?, ?, 'Merkez', ?, ?)`
        )
        .bind(defaultOrgId, enterpriseBlindId, caller.blindId, now),
      // Creator ONLY becomes Global Admin of THEIR newly created enterprise!
      db
        .prepare(
          `INSERT INTO whitedesk_admins (
            white_id, blind_id, enterprise_blind_id, alias, role, pub_key,
            authority_sig, signed_by_blind_id, signed_by_pub_key, signed_at,
            unit_id, app_id, categories, is_active, date_time, created_at
          ) VALUES (?, ?, ?, ?, 'global_admin', ?, ?, ?, ?, ?, 'all', 'all', '["all"]', 1, ?, ?)
          ON CONFLICT(white_id) DO UPDATE SET
            blind_id = excluded.blind_id,
            enterprise_blind_id = excluded.enterprise_blind_id,
            alias = excluded.alias,
            role = 'global_admin',
            pub_key = excluded.pub_key,
            authority_sig = COALESCE(excluded.authority_sig, whitedesk_admins.authority_sig),
            signed_by_blind_id = COALESCE(excluded.signed_by_blind_id, whitedesk_admins.signed_by_blind_id),
            signed_by_pub_key = COALESCE(excluded.signed_by_pub_key, whitedesk_admins.signed_by_pub_key),
            signed_at = COALESCE(excluded.signed_at, whitedesk_admins.signed_at),
            is_active = 1`
        )
        .bind(
          caller.blindId,
          caller.blindId,
          enterpriseBlindId,
          gaAlias,
          caller.publicKeyHex,
          certSig,
          certSig ? caller.blindId : null,
          certSig ? caller.publicKeyHex : null,
          certSignedAt,
          now,
          now
        ),
    ]);

    // Generate unified CSPRNG Genesis Bundle keys (1 admin recovery + 10 user access keys) on the server!
    const adminRec = await createUnifiedServerCode({
      db,
      type: 'admin',
      prefixOverride: 'adm_rec_',
      tenantBlindId: enterpriseBlindId,
      orgId: defaultOrgId,
      appId: 'whitedesk',
      createdByBlindId: caller.blindId,
      wdrunWrapPubKeyHex,
    });

    const userAccessKeys: string[] = [];
    for (let i = 0; i < 10; i++) {
      const uCode = await createUnifiedServerCode({
        db,
        type: 'user',
        prefixOverride: 'usr_acc_',
        tenantBlindId: enterpriseBlindId,
        orgId: defaultOrgId,
        appId: 'whitedesk',
        maxUses: 1,
        createdByBlindId: caller.blindId,
        wdrunWrapPubKeyHex,
      });
      userAccessKeys.push(uCode.rawCode);
    }

    return jsonRes(
      {
        success: true,
        enterprise_blind_id: enterpriseBlindId,
        enterprise_name: cleanName,
        admin_recovery_key: adminRec.rawCode,
        user_access_keys: userAccessKeys,
      },
      200,
      corsHeaders
    );
  }

  if (method === 'GET' && path === '/api/enterprises/list') {
    if (!(caller.isActiveAdmin && caller.role === 'founder')) {
      // Non-founders only receive their own enterprise
      const ownEntId = caller.effectiveEnterpriseBlindId;
      if (!ownEntId) return jsonRes({ success: true, tenants: [] }, 200, corsHeaders);
      const row = await db
        .prepare(
          `SELECT enterprise_blind_id, name, COALESCE(description, '') AS description, org_pub, is_founder_enterprise, created_at FROM whitedesk_enterprises WHERE enterprise_blind_id = ? LIMIT 1`
        )
        .bind(ownEntId)
        .first<any>();
      return jsonRes({ success: true, tenants: row ? [row] : [] }, 200, corsHeaders);
    }
    const { results } = await db
      .prepare(
        `SELECT enterprise_blind_id, name, COALESCE(description, '') AS description, org_pub, is_founder_enterprise, created_at
         FROM whitedesk_enterprises
         ORDER BY is_founder_enterprise DESC, created_at ASC`
      )
      .all<any>();
    return jsonRes({ success: true, tenants: results || [] }, 200, corsHeaders);
  }

  if (method === 'GET' && path === '/api/enterprises/config') {
    const requestedEnt = String(
      url.searchParams.get('enterprise_blind_id') || caller.effectiveEnterpriseBlindId || ''
    ).trim();
    const hasAccess = canCallerAccessTenant(caller, requestedEnt, false);
    // Founder sells the licenses: for customer enterprises only plan and subscription fields are returned.
    const isLicenseView = !hasAccess && caller.isActiveAdmin && caller.role === 'founder';
    if (!requestedEnt || (!hasAccess && !isLicenseView)) {
      return jsonRes({ success: false, error: 'Forbidden: tenant access denied' }, 403, corsHeaders);
    }

    const row = await db
      .prepare(
        `SELECT e.enterprise_blind_id, e.name, COALESCE(e.description, '') AS description,
                e.org_pub, e.custom_fields, e.catalog,
                e.advanced_features_config, e.logo_uri, e.logo_align,
                COALESCE(e.plan_id, 'trial') AS resolved_plan_id,
                COALESCE(e.billing_cycle, 'monthly') AS resolved_billing_cycle,
                e.subscription_start_at, e.subscription_end_at,
                p.name AS plan_name, p.tier_level, p.monthly_price, p.annual_price,
                p.features, p.grace_period, p.grace_period_warning_interval,
                p.file_transfer_limit, p.no_attachment_limit
         FROM whitedesk_enterprises e
         LEFT JOIN whitedesk_license_plans p ON COALESCE(e.plan_id, 'trial') = p.id
         WHERE e.enterprise_blind_id = ?
         LIMIT 1`
      )
      .bind(requestedEnt)
      .first<any>();

    if (!row) {
      return jsonRes({ success: false, error: 'Enterprise not found' }, 404, corsHeaders);
    }
    if (isLicenseView) {
      for (const key of ['custom_fields', 'catalog', 'advanced_features_config', 'org_pub']) delete row[key];
    }

    // Counting reads one index row per member, so screens that do not show the numbers send `stats=0`
    if (url.searchParams.get('stats') === '0') {
      return jsonRes({ success: true, enterprise: row }, 200, corsHeaders);
    }
    const [admCnt, usrCnt] = await Promise.all([
      db
        .prepare('SELECT COUNT(*) AS cnt FROM whitedesk_admins WHERE enterprise_blind_id = ? AND is_active = 1')
        .bind(requestedEnt)
        .first<{ cnt: number }>(),
      db
        .prepare("SELECT COUNT(*) AS cnt FROM whitedesk_user_bindings WHERE enterprise_blind_id = ? AND status IN ('approved', 'active')")
        .bind(requestedEnt)
        .first<{ cnt: number }>(),
    ]);

    return jsonRes(
      {
        success: true,
        enterprise: row,
        stats: {
          admin_count: Number(admCnt?.cnt || 0),
          user_count: Number(usrCnt?.cnt || 0),
        },
      },
      200,
      corsHeaders
    );
  }

  if (method === 'POST' && path === '/api/enterprises/config') {
    const targetEnt = String(
      body.enterprise_blind_id || caller.adminEnterpriseBlindId || ''
    ).trim();
    if (!canCallerManageTenant(caller, targetEnt)) {
      return jsonRes({ success: false, error: 'Forbidden: Global Admin or Founder required' }, 403, corsHeaders);
    }

    const sets: string[] = [];
    const vals: any[] = [];
    if (body.name !== undefined && String(body.name).trim()) {
      sets.push('name = ?');
      vals.push(String(body.name).trim().slice(0, 120));
    }
    if (body.description !== undefined) {
      sets.push('description = ?');
      vals.push(String(body.description ?? '').trim().slice(0, 200));
    }
    if (body.custom_fields !== undefined) {
      sets.push('custom_fields = ?');
      vals.push(
        typeof body.custom_fields === 'string' ? body.custom_fields : JSON.stringify(body.custom_fields)
      );
    }
    if (body.catalog !== undefined) {
      sets.push('catalog = ?');
      vals.push(typeof body.catalog === 'string' ? body.catalog : JSON.stringify(body.catalog));
    }
    if (body.advanced_features_config !== undefined) {
      sets.push('advanced_features_config = ?');
      vals.push(
        typeof body.advanced_features_config === 'string'
          ? body.advanced_features_config
          : JSON.stringify(body.advanced_features_config)
      );
    }
    if (sets.length === 0) {
      return jsonRes({ success: false, error: 'No fields to update' }, 400, corsHeaders);
    }
    vals.push(targetEnt);
    const res = await db
      .prepare(`UPDATE whitedesk_enterprises SET ${sets.join(', ')} WHERE enterprise_blind_id = ?`)
      .bind(...vals)
      .run();
    return jsonRes({ success: true, changes: (res as any)?.meta?.changes ?? 0 }, 200, corsHeaders);
  }

  // Test-phase license plan activation (ONLY Founder in Phase 2/3; full payment verification is Phase 4)
  if (method === 'POST' && path === '/api/enterprises/license') {
    const targetEnt = String(body.enterprise_blind_id || caller.adminEnterpriseBlindId || '').trim();
    if (!(caller.isActiveAdmin && caller.role === 'founder')) {
      return jsonRes(
        { success: false, error: 'License plan mutations require Founder authority' },
        403,
        corsHeaders
      );
    }
    const planId = String(body.plan_id || 'trial').toLowerCase();
    if (!['trial', 'core', 'live'].includes(planId)) {
      return jsonRes({ success: false, error: 'Invalid plan_id' }, 400, corsHeaders);
    }
    const cycle = String(body.billing_cycle || 'monthly').toLowerCase() === 'annual' ? 'annual' : 'monthly';
    const now = Date.now();
    const days = planId === 'trial' ? 7 : cycle === 'annual' ? 365 : 30;
    const startIso = new Date(now).toISOString();
    const endIso = new Date(now + days * 24 * 3600 * 1000).toISOString();
    await db
      .prepare(
        `UPDATE whitedesk_enterprises
         SET plan_id = ?, billing_cycle = ?, subscription_start_at = ?, subscription_end_at = ?
         WHERE enterprise_blind_id = ?`
      )
      .bind(planId, cycle, startIso, endIso, targetEnt)
      .run();
    return jsonRes({ success: true, plan_id: planId, billing_cycle: cycle }, 200, corsHeaders);
  }

  // =========================================================================
  // 4. STATION / PROVISIONING DESK ENDPOINTS (`/api/station/*`)
  // =========================================================================

  // 4.1 Admins List & Mutations
  if (path === '/api/station/admins') {
    if (method === 'GET') {
      const requestedEnt = resolveListEnterprise(caller, url.searchParams.get('enterprise_blind_id'));

      if (!canCallerAccessTenant(caller, requestedEnt, false)) {
        return jsonRes({ success: false, error: 'Cross-tenant admin listing denied' }, 403, corsHeaders);
      }

      const { results } = await db
        .prepare(
          `SELECT COALESCE(a.blind_id, a.white_id) AS white_id, a.blind_id, a.enterprise_blind_id,
                  a.unit_id, a.app_id, a.categories, a.alias, a.role, a.pub_key,
                  a.authority_sig, a.signed_by_blind_id, a.signed_by_pub_key, a.signed_at,
                  a.is_active, a.granted_by, a.assigned_tickets_count, a.last_assigned_at, a.created_at,
                  e.name AS enterprise_name, e.org_pub AS enterprise_org_pub
           FROM whitedesk_admins a
           LEFT JOIN whitedesk_enterprises e ON a.enterprise_blind_id = e.enterprise_blind_id
           WHERE a.enterprise_blind_id = ? OR a.role = 'founder'
           ORDER BY a.created_at ASC`
        )
        .bind(requestedEnt)
        .all<any>();
      return jsonRes({ success: true, admins: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || 'upsert');
      const targetBlind = normalizeOrDeriveBlindId(String(body.target_blind_id || body.white_id || ''));
      if (!targetBlind) {
        return jsonRes({ success: false, error: 'Valid target blind_id required' }, 400, corsHeaders);
      }

      const existingTarget = await db
        .prepare('SELECT * FROM whitedesk_admins WHERE white_id = ? OR blind_id = ? LIMIT 1')
        .bind(targetBlind, targetBlind)
        .first<any>();

      const targetEnt = String(
        body.enterprise_blind_id || existingTarget?.enterprise_blind_id || caller.adminEnterpriseBlindId || ''
      ).trim();

      // Founder may only appoint the Global Admin of a customer enterprise (same authority as a Global Admin code).
      const isGlobalAdminAppointment =
        caller.isActiveAdmin &&
        caller.role === 'founder' &&
        Boolean(targetEnt) &&
        String(body.role || '').toLowerCase() === 'global_admin' &&
        ['upsert', 'promote', 'replace_global_admin'].includes(action);
      if (!canCallerManageTenant(caller, targetEnt) && !isGlobalAdminAppointment) {
        return jsonRes({ success: false, error: 'Forbidden: Global Admin or Founder required' }, 403, corsHeaders);
      }
      // An admin row belongs to one enterprise; another enterprise cannot change, remove or take it over.
      if (existingTarget && String(existingTarget.enterprise_blind_id || '') !== targetEnt) {
        return jsonRes({ success: false, error: 'Admin belongs to another enterprise' }, 403, corsHeaders);
      }
      if (existingTarget?.role === 'founder' && caller.role !== 'founder') {
        return jsonRes({ success: false, error: 'Cannot modify Founder' }, 403, corsHeaders);
      }

      const now = Date.now();

      if (action === 'toggle_active') {
        if (!existingTarget) return jsonRes({ success: false, error: 'Admin not found' }, 404, corsHeaders);
        const nextActive = existingTarget.is_active ? 0 : 1;
        await db
          .prepare('UPDATE whitedesk_admins SET is_active = ? WHERE white_id = ? OR blind_id = ?')
          .bind(nextActive, targetBlind, targetBlind)
          .run();
        onAuthorityChanged?.({ enterpriseId: targetEnt, people: [targetBlind] });
        return jsonRes({ success: true, is_active: Boolean(nextActive) }, 200, corsHeaders);
      }

      if (action === 'remove') {
        if (existingTarget) {
          await db.batch([
            db
              .prepare(
                `INSERT INTO whitedesk_user_bindings (user_blind_id, pub_key, enterprise_blind_id, unit_id, app_id, alias, status, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, 'approved', ?)
                 ON CONFLICT(user_blind_id) DO UPDATE SET
                   status = 'approved', enterprise_blind_id = excluded.enterprise_blind_id,
                   unit_id = excluded.unit_id, app_id = excluded.app_id
                 WHERE whitedesk_user_bindings.enterprise_blind_id = excluded.enterprise_blind_id
                    OR whitedesk_user_bindings.status = 'removed'`
              )
              .bind(
                targetBlind,
                existingTarget.pub_key || null,
                targetEnt,
                existingTarget.unit_id || 'default',
                existingTarget.app_id || 'whitedesk',
                existingTarget.alias || 'User',
                now
              ),
            db
              .prepare('DELETE FROM whitedesk_admins WHERE white_id = ? OR blind_id = ?')
              .bind(targetBlind, targetBlind),
            // Revoke any active profile transition tokens for the revoked admin! (Y5)
            db
              .prepare('DELETE FROM whitedesk_recovery_hashes WHERE target_blind_id = ?')
              .bind(targetBlind),
          ]);
          onAuthorityChanged?.({ enterpriseId: targetEnt, people: [targetBlind] });
        }
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      if (action === 'update_alloc') {
        const cleanOrg = String(body.unit_id || body.org_id || 'all').trim();
        const cleanApp = String(body.app_id || 'all').trim();
        const cleanCats = JSON.stringify(
          Array.isArray(body.categories) && body.categories.length > 0 ? body.categories : ['all']
        );
        await db
          .prepare(
            'UPDATE whitedesk_admins SET unit_id = ?, app_id = ?, categories = ? WHERE white_id = ? OR blind_id = ?'
          )
          .bind(cleanOrg, cleanApp, cleanCats, targetBlind, targetBlind)
          .run();
        onAuthorityChanged?.({ enterpriseId: targetEnt, people: [targetBlind] });
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      // action === 'upsert' / 'promote' / 'replace_global_admin'
      const requestedRole = String(body.role || 'admin').toLowerCase();
      if (requestedRole === 'founder') {
        return jsonRes({ success: false, error: 'Founder promotion via station API denied' }, 403, corsHeaders);
      }
      if (requestedRole === 'global_admin' && caller.role !== 'founder') {
        return jsonRes({ success: false, error: 'Only Founder can assign Global Admin' }, 403, corsHeaders);
      }

      // Look up target's registered public key
      const pkRow = await db
        .prepare('SELECT pub_key FROM whitedesk_public_keys WHERE blind_id = ? LIMIT 1')
        .bind(targetBlind)
        .first<any>();
      const targetPubKey = pkRow?.pub_key || existingTarget?.pub_key || null;

      // Verify caller's authority certificate signature if provided
      let certSig: string | null = existingTarget?.authority_sig || null;
      let certSignedByBlind: string | null = existingTarget?.signed_by_blind_id || null;
      let certSignedByPub: string | null = existingTarget?.signed_by_pub_key || null;
      let certSignedAt: number | null = existingTarget?.signed_at || null;

      if (body.authority_sig && body.signed_at && targetPubKey) {
        const canonical = buildAdminAuthorityCanonicalString({
          blindId: targetBlind,
          publicKeyHex: targetPubKey,
          role: requestedRole,
          enterpriseBlindId: targetEnt,
          signedAt: Number(body.signed_at),
        });
        if (verifyUtf8WithP256(canonical, String(body.authority_sig), caller.publicKeyHex)) {
          certSig = String(body.authority_sig);
          certSignedByBlind = caller.blindId;
          certSignedByPub = caller.publicKeyHex;
          certSignedAt = Number(body.signed_at);
        }
      }

      const stmts: D1PreparedStatement[] = [];
      const replaced = requestedRole === 'global_admin' ? await listGlobalAdminIds(db, targetEnt, targetBlind) : [];
      // Decision 56 & O7: If assigning a new Global Admin, DELETE the old Global Admin of that enterprise!
      if (requestedRole === 'global_admin') {
        stmts.push(
          db
            .prepare(
              `UPDATE transient_messages
               SET needs_reencrypt_for = ?
               WHERE recipient_blind_id IN (
                 SELECT COALESCE(blind_id, white_id) FROM whitedesk_admins
                 WHERE enterprise_blind_id = ? AND role = 'global_admin' AND white_id != ?
               )`
            )
            .bind(targetBlind, targetEnt, targetBlind)
        );
        stmts.push(
          db
            .prepare(
              `DELETE FROM whitedesk_admins
               WHERE enterprise_blind_id = ? AND role = 'global_admin' AND white_id != ? AND COALESCE(blind_id, '') != ?`
            )
            .bind(targetEnt, targetBlind, targetBlind)
        );
      }

      const alias = String(body.alias || existingTarget?.alias || '').trim().slice(0, 64);
      const orgId = String(body.unit_id || body.org_id || existingTarget?.unit_id || 'all').trim();
      const appId = String(body.app_id || existingTarget?.app_id || 'all').trim();
      const catsJson = JSON.stringify(
        Array.isArray(body.categories) ? body.categories : ['all']
      );

      stmts.push(
        db
          .prepare(
            `INSERT INTO whitedesk_admins (
              white_id, blind_id, enterprise_blind_id, unit_id, app_id, categories,
              alias, role, pub_key, authority_sig, signed_by_blind_id, signed_by_pub_key, signed_at,
              is_active, granted_by, date_time, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            ON CONFLICT(white_id) DO UPDATE SET
              blind_id = excluded.blind_id,
              enterprise_blind_id = excluded.enterprise_blind_id,
              unit_id = excluded.unit_id,
              app_id = excluded.app_id,
              categories = excluded.categories,
              alias = excluded.alias,
              role = excluded.role,
              pub_key = COALESCE(excluded.pub_key, whitedesk_admins.pub_key),
              authority_sig = COALESCE(excluded.authority_sig, whitedesk_admins.authority_sig),
              signed_by_blind_id = COALESCE(excluded.signed_by_blind_id, whitedesk_admins.signed_by_blind_id),
              signed_by_pub_key = COALESCE(excluded.signed_by_pub_key, whitedesk_admins.signed_by_pub_key),
              signed_at = COALESCE(excluded.signed_at, whitedesk_admins.signed_at),
              is_active = 1,
              granted_by = excluded.granted_by`
          )
          .bind(
            targetBlind,
            targetBlind,
            targetEnt,
            orgId,
            appId,
            catsJson,
            alias,
            requestedRole,
            targetPubKey,
            certSig,
            certSignedByBlind,
            certSignedByPub,
            certSignedAt,
            caller.blindId,
            now,
            now
          )
      );

      await db.batch(stmts);
      onAuthorityChanged?.({
        enterpriseId: targetEnt,
        people: [targetBlind, ...replaced],
        reencryptSenders: await listReencryptSenders(db, replaced, targetBlind),
      });
      return jsonRes({ success: true, blind_id: targetBlind, pub_key: targetPubKey }, 200, corsHeaders);
    }
  }

  // 4.2 Organizations (`/api/station/orgs`)
  if (path === '/api/station/orgs') {
    if (method === 'GET') {
      const requestedEnt = resolveListEnterprise(caller, url.searchParams.get('enterprise_blind_id'));
      if (!canCallerAccessTenant(caller, requestedEnt, false)) {
        return jsonRes({ success: false, error: 'Cross-tenant org listing denied' }, 403, corsHeaders);
      }
      const { results } = await db
        .prepare(
          'SELECT unit_id, enterprise_blind_id, name, created_at FROM whitedesk_units WHERE enterprise_blind_id = ? ORDER BY created_at ASC'
        )
        .bind(requestedEnt)
        .all<any>();
      return jsonRes({ success: true, orgs: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || 'add');
      const targetEnt = String(body.enterprise_blind_id || caller.adminEnterpriseBlindId || '').trim();
      if (!canCallerManageTenant(caller, targetEnt)) {
        return jsonRes({ success: false, error: 'Forbidden: Global Admin or Founder required' }, 403, corsHeaders);
      }

      if (action === 'remove') {
        const cleanSource = String(body.unit_id || body.org_id || '').trim().toLowerCase();
        const cleanTarget = String(body.reassign_unit_id || body.reassign_org_id || 'default').trim().toLowerCase();
        if (!cleanSource) return jsonRes({ success: false, error: 'unit_id required' }, 400, corsHeaders);
        await db.batch([
          db
            .prepare('UPDATE whitedesk_admins SET unit_id = ? WHERE enterprise_blind_id = ? AND unit_id = ?')
            .bind(cleanTarget, targetEnt, cleanSource),
          db
            .prepare('UPDATE whitedesk_apps SET unit_id = ? WHERE enterprise_blind_id = ? AND unit_id = ?')
            .bind(cleanTarget, targetEnt, cleanSource),
          db
            .prepare('UPDATE whitedesk_categories SET unit_id = ? WHERE enterprise_blind_id = ? AND unit_id = ?')
            .bind(cleanTarget, targetEnt, cleanSource),
          db
            .prepare('DELETE FROM whitedesk_units WHERE enterprise_blind_id = ? AND unit_id = ?')
            .bind(targetEnt, cleanSource),
        ]);
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      const cleanId = String(body.unit_id || body.org_id || '').trim().toLowerCase();
      const cleanName = String(body.name || cleanId).trim().slice(0, 80);
      if (!cleanId || !cleanName) {
        return jsonRes({ success: false, error: 'unit_id and name required' }, 400, corsHeaders);
      }
      const now = Date.now();
      await db
        .prepare(
          `INSERT INTO whitedesk_units (unit_id, enterprise_blind_id, name, created_by, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(enterprise_blind_id, unit_id) DO UPDATE SET name = excluded.name`
        )
        .bind(cleanId, targetEnt, cleanName, caller.blindId, now)
        .run();
      return jsonRes({ success: true, unit_id: cleanId }, 200, corsHeaders);
    }
  }

  // 4.3 Applications & Categories (`/api/station/apps` & `/api/station/categories`)
  if (path === '/api/station/apps') {
    if (method === 'GET') {
      const requestedEnt = resolveListEnterprise(caller, url.searchParams.get('enterprise_blind_id'));
      if (!canCallerAccessTenant(caller, requestedEnt, false)) {
        return jsonRes({ success: false, error: 'Cross-tenant apps listing denied' }, 403, corsHeaders);
      }
      const { results } = await db
        .prepare('SELECT * FROM whitedesk_apps WHERE enterprise_blind_id = ? ORDER BY app_id ASC')
        .bind(requestedEnt)
        .all<any>();
      return jsonRes({ success: true, apps: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || 'add');
      const targetEnt = String(body.enterprise_blind_id || caller.adminEnterpriseBlindId || '').trim();
      if (!canCallerManageTenant(caller, targetEnt)) {
        return jsonRes({ success: false, error: 'Forbidden' }, 403, corsHeaders);
      }
      const cleanAppId = String(body.app_id || '').trim().toLowerCase();
      if (!cleanAppId) return jsonRes({ success: false, error: 'app_id required' }, 400, corsHeaders);

      if (action === 'remove') {
        if (cleanAppId === 'inwhite' || cleanAppId === 'whitedesk') {
          return jsonRes({ success: false, error: 'Core app cannot be deleted' }, 400, corsHeaders);
        }
        await db.batch([
          db
            .prepare('DELETE FROM whitedesk_apps WHERE app_id = ? AND enterprise_blind_id = ?')
            .bind(cleanAppId, targetEnt),
          db
            .prepare('DELETE FROM whitedesk_categories WHERE app_id = ? AND enterprise_blind_id = ?')
            .bind(cleanAppId, targetEnt),
          db
            .prepare("UPDATE whitedesk_admins SET app_id = 'all' WHERE app_id = ? AND enterprise_blind_id = ?")
            .bind(cleanAppId, targetEnt),
        ]);
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      if (action === 'move') {
        const cleanOrg = String(body.unit_id || body.org_id || 'default').trim();
        await db
          .prepare('UPDATE whitedesk_apps SET unit_id = ? WHERE app_id = ? AND enterprise_blind_id = ?')
          .bind(cleanOrg, cleanAppId, targetEnt)
          .run();
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      const cleanName = String(body.name || cleanAppId).trim().slice(0, 80);
      const cleanOrg = String(body.unit_id || body.org_id || 'default').trim();
      await db
        .prepare(
          `INSERT INTO whitedesk_apps (app_id, enterprise_blind_id, unit_id, name, icon, is_active, created_at)
           VALUES (?, ?, ?, ?, 'AppWindow', 1, ?)
           ON CONFLICT(enterprise_blind_id, app_id) DO UPDATE SET is_active = 1, name = excluded.name, unit_id = excluded.unit_id`
        )
        .bind(cleanAppId, targetEnt, cleanOrg, cleanName, Date.now())
        .run();
      return jsonRes({ success: true, app_id: cleanAppId }, 200, corsHeaders);
    }
  }

  if (path === '/api/station/categories') {
    if (method === 'GET') {
      const requestedEnt = resolveListEnterprise(caller, url.searchParams.get('enterprise_blind_id'));
      if (!canCallerAccessTenant(caller, requestedEnt, false)) {
        return jsonRes({ success: false, error: 'Cross-tenant categories denied' }, 403, corsHeaders);
      }
      const { results } = await db
        .prepare(
          `SELECT * FROM whitedesk_categories
           WHERE is_active = 1 AND (enterprise_blind_id = ? OR enterprise_blind_id = 'default')
           ORDER BY created_at ASC`
        )
        .bind(requestedEnt)
        .all<any>();
      return jsonRes({ success: true, categories: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || 'add');
      const targetEnt = String(body.enterprise_blind_id || caller.adminEnterpriseBlindId || '').trim();
      if (!canCallerManageTenant(caller, targetEnt)) {
        return jsonRes({ success: false, error: 'Forbidden' }, 403, corsHeaders);
      }
      const catId = String(body.category_id || '').trim();
      if (!catId) return jsonRes({ success: false, error: 'category_id required' }, 400, corsHeaders);

      if (action === 'delete') {
        await db
          .prepare('DELETE FROM whitedesk_categories WHERE category_id = ? AND enterprise_blind_id = ?')
          .bind(catId, targetEnt)
          .run();
        const { results } = await db
          .prepare('SELECT category_id, categories FROM whitedesk_categories WHERE enterprise_blind_id = ? AND is_active = 1')
          .bind(targetEnt)
          .all<any>();
        for (const r of results || []) {
          try {
            const parsed = typeof r.categories === 'string' ? JSON.parse(r.categories) : [];
            if (Array.isArray(parsed) && parsed.some((c: any) => c.id === catId || c.key === catId)) {
              const updated = parsed.filter((c: any) => c.id !== catId && c.key !== catId);
              if (updated.length === 0) {
                await db
                  .prepare('DELETE FROM whitedesk_categories WHERE category_id = ? AND enterprise_blind_id = ?')
                  .bind(r.category_id, targetEnt)
                  .run();
              } else {
                await db
                  .prepare(
                    "UPDATE whitedesk_categories SET categories = ?, updated_at = datetime('now') WHERE category_id = ? AND enterprise_blind_id = ?"
                  )
                  .bind(JSON.stringify(updated), r.category_id, targetEnt)
                  .run();
              }
            }
          } catch {}
        }
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      if (action === 'assign_target') {
        const cleanOrg = String(body.unit_id || body.org_id || 'all').trim().toLowerCase();
        const cleanApp = String(body.app_id || 'all').trim().toLowerCase();
        await db
          .prepare(
            "UPDATE whitedesk_categories SET unit_id = ?, app_id = ?, updated_at = datetime('now') WHERE category_id = ? AND enterprise_blind_id = ?"
          )
          .bind(cleanOrg, cleanApp, catId, targetEnt)
          .run();
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      const cleanOrg = String(body.unit_id || body.org_id || 'all').trim().toLowerCase();
      const cleanApp = String(body.app_id || 'all').trim().toLowerCase();
      const catPayload = Array.isArray(body.categories) ? body.categories : [];
      await db
        .prepare(
          `INSERT INTO whitedesk_categories (
            category_id, enterprise_blind_id, unit_id, app_id, scope_type, categories, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'app', ?, 1, datetime('now'), datetime('now'))
          ON CONFLICT(enterprise_blind_id, category_id) DO UPDATE SET
            categories = excluded.categories,
            unit_id = excluded.unit_id,
            app_id = excluded.app_id,
            updated_at = datetime('now'),
            is_active = 1`
        )
        .bind(catId, targetEnt, cleanOrg, cleanApp, JSON.stringify(catPayload))
        .run();
      return jsonRes({ success: true }, 200, corsHeaders);
    }
  }

  // 4.4 Approvals (`/api/station/approvals`)
  if (path === '/api/station/approvals') {
    if (method === 'GET') {
      if (!caller.isActiveAdmin) {
        return jsonRes({ success: false, error: 'Admin required' }, 403, corsHeaders);
      }
      if (caller.role === 'founder') {
        const { results } = await db
          .prepare(
            "SELECT * FROM whitedesk_approvals WHERE status = 'pending' AND (enterprise_blind_id = ? OR type = 'global_admin') ORDER BY requested_at DESC"
          )
          .bind(caller.adminEnterpriseBlindId)
          .all<any>();
        return jsonRes({ success: true, approvals: results || [] }, 200, corsHeaders);
      }
      if (caller.role === 'global_admin') {
        const { results } = await db
          .prepare(
            "SELECT * FROM whitedesk_approvals WHERE enterprise_blind_id = ? AND type IN ('admin', 'user', 'delete_app', 'delete_org') AND status = 'pending' ORDER BY requested_at DESC"
          )
          .bind(caller.adminEnterpriseBlindId)
          .all<any>();
        return jsonRes({ success: true, approvals: results || [] }, 200, corsHeaders);
      }
      const { results } = await db
        .prepare(
          "SELECT * FROM whitedesk_approvals WHERE enterprise_blind_id = ? AND type = 'user' AND status = 'pending' ORDER BY requested_at DESC"
        )
        .bind(caller.adminEnterpriseBlindId)
        .all<any>();
      return jsonRes({ success: true, approvals: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || '');
      const now = Date.now();

      if (action === 'request_deletion') {
        if (!caller.isActiveAdmin) {
          return jsonRes({ success: false, error: 'Admin required' }, 403, corsHeaders);
        }
        const delType = body.type === 'delete_app' ? 'delete_app' : 'delete_org';
        const targetId = String(body.target_id || '').trim().toLowerCase();
        const entId = caller.adminEnterpriseBlindId || '';
        await db
          .prepare(
            `INSERT INTO whitedesk_approvals (
              type, enterprise_blind_id, candidate_white_id, candidate_blind_id, candidate_alias,
              target_app_id, target_unit_id, status, requested_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
          )
          .bind(
            delType,
            entId,
            caller.blindId,
            caller.blindId,
            caller.alias || null,
            delType === 'delete_app' ? targetId : null,
            delType === 'delete_org' ? targetId : null,
            now
          )
          .run();
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      if (action === 'review') {
        const approvalId = Number(body.approval_id);
        const approve = Boolean(body.approve);
        const appRow = await db
          .prepare('SELECT * FROM whitedesk_approvals WHERE id = ? LIMIT 1')
          .bind(approvalId)
          .first<any>();
        if (!appRow) return jsonRes({ success: false, error: 'Approval not found' }, 404, corsHeaders);

        // Authorization check
        if (appRow.type === 'global_admin' && caller.role !== 'founder') {
          return jsonRes({ success: false, error: 'Only Founder can approve Global Admin' }, 403, corsHeaders);
        }
        if (
          ['admin', 'delete_app', 'delete_org'].includes(appRow.type) &&
          !canCallerManageTenant(caller, appRow.enterprise_blind_id)
        ) {
          return jsonRes({ success: false, error: 'Global Admin or Founder required' }, 403, corsHeaders);
        }
        if (appRow.type === 'user' && !canCallerAccessTenant(caller, appRow.enterprise_blind_id, true)) {
          return jsonRes({ success: false, error: 'Enterprise Admin required' }, 403, corsHeaders);
        }

        const newStatus = approve ? 'approved' : 'rejected';
        const stmts: D1PreparedStatement[] = [
          db
            .prepare('UPDATE whitedesk_approvals SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?')
            .bind(newStatus, now, caller.blindId, approvalId),
        ];

        const candBlind = normalizeOrDeriveBlindId(
          String(appRow.candidate_blind_id || appRow.candidate_white_id || '')
        );
        const tenantBlind = String(appRow.enterprise_blind_id);
        const changesAuthority = approve && Boolean(candBlind) && ['global_admin', 'admin', 'user'].includes(appRow.type);
        const replaced =
          changesAuthority && appRow.type === 'global_admin' ? await listGlobalAdminIds(db, tenantBlind, candBlind) : [];

        if (approve) {

          if (appRow.type === 'global_admin' && candBlind) {
            // O7: Delete old Global Admin of this enterprise when a new Global Admin is approved!
            stmts.push(
              db
                .prepare(
                  `UPDATE transient_messages
                   SET needs_reencrypt_for = ?
                   WHERE recipient_blind_id IN (
                     SELECT COALESCE(blind_id, white_id) FROM whitedesk_admins
                     WHERE enterprise_blind_id = ? AND role = 'global_admin' AND white_id != ?
                   )`
                )
                .bind(candBlind, tenantBlind, candBlind)
            );
            stmts.push(
              db
                .prepare(
                  `DELETE FROM whitedesk_admins
                   WHERE enterprise_blind_id = ? AND role = 'global_admin' AND white_id != ? AND COALESCE(blind_id, '') != ?`
                )
                .bind(tenantBlind, candBlind, candBlind)
            );
            stmts.push(
              db
                .prepare(
                  `INSERT INTO whitedesk_admins (
                    white_id, blind_id, enterprise_blind_id, alias, role, pub_key, unit_id, app_id, is_active, created_at
                  ) VALUES (?, ?, ?, '', 'global_admin', ?, 'all', 'all', 1, ?)
                  ON CONFLICT(white_id) DO UPDATE SET
                    blind_id = excluded.blind_id,
                    enterprise_blind_id = excluded.enterprise_blind_id,
                    role = 'global_admin',
                    is_active = 1`
                )
                .bind(candBlind, candBlind, tenantBlind, appRow.candidate_pub_key || null, now)
            );
          } else if (appRow.type === 'admin' && candBlind) {
            stmts.push(
              db
                .prepare(
                  `INSERT INTO whitedesk_admins (
                    white_id, blind_id, enterprise_blind_id, alias, role, pub_key, unit_id, app_id, is_active, created_at
                  ) VALUES (?, ?, ?, ?, 'admin', ?, ?, ?, 1, ?)
                  ON CONFLICT(white_id) DO UPDATE SET
                    blind_id = excluded.blind_id,
                    enterprise_blind_id = excluded.enterprise_blind_id,
                    role = 'admin',
                    is_active = 1`
                )
                .bind(
                  candBlind,
                  candBlind,
                  tenantBlind,
                  appRow.candidate_alias || '',
                  appRow.candidate_pub_key || null,
                  appRow.target_unit_id || 'default',
                  appRow.target_app_id || 'all',
                  now
                )
            );
          } else if (appRow.type === 'user' && candBlind) {
            stmts.push(
              db
                .prepare(
                  `INSERT INTO whitedesk_user_bindings (
                    user_blind_id, pub_key, enterprise_blind_id, unit_id, app_id, alias, status, created_at
                  ) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?)
                  ON CONFLICT(user_blind_id) DO UPDATE SET
                    status = 'approved',
                    pub_key = COALESCE(excluded.pub_key, whitedesk_user_bindings.pub_key),
                    enterprise_blind_id = excluded.enterprise_blind_id,
                    unit_id = excluded.unit_id,
                    app_id = excluded.app_id`
                )
                .bind(
                  candBlind,
                  appRow.candidate_pub_key || null,
                  tenantBlind,
                  appRow.target_unit_id || 'default',
                  appRow.target_app_id || 'whitedesk',
                  appRow.candidate_alias || 'User',
                  now
                )
            );
          } else if (appRow.type === 'delete_app' && appRow.target_app_id) {
            stmts.push(
              db
                .prepare('DELETE FROM whitedesk_apps WHERE app_id = ? AND enterprise_blind_id = ?')
                .bind(String(appRow.target_app_id), tenantBlind)
            );
          } else if (appRow.type === 'delete_org' && appRow.target_unit_id) {
            stmts.push(
              db
                .prepare('DELETE FROM whitedesk_units WHERE unit_id = ? AND enterprise_blind_id = ?')
                .bind(String(appRow.target_unit_id), tenantBlind)
            );
          }
        }

        await db.batch(stmts);
        if (changesAuthority) {
          onAuthorityChanged?.({
            enterpriseId: tenantBlind,
            people: [candBlind, ...replaced],
            reencryptSenders: await listReencryptSenders(db, replaced, candBlind),
          });
        }
        return jsonRes({ success: true, status: newStatus }, 200, corsHeaders);
      }
    }
  }

  // 4.5 Members & User Bindings (`/api/station/users`)
  if (path === '/api/station/users') {
    if (method === 'GET') {
      const requestedEnt = String(
        url.searchParams.get('enterprise_blind_id') || caller.effectiveEnterpriseBlindId || ''
      ).trim();
      const orgFilter = String(url.searchParams.get('unit_id') || url.searchParams.get('org_id') || '').trim();
      if (!canCallerAccessTenant(caller, requestedEnt, false)) {
        return jsonRes({ success: false, error: 'Cross-tenant members denied' }, 403, corsHeaders);
      }
      const isSpecificOrg = orgFilter && orgFilter !== 'all' && orgFilter !== '*' && orgFilter !== 'global';
      const memberSet = new Set<string>();

      const uQuery = isSpecificOrg
        ? `SELECT user_blind_id FROM whitedesk_user_bindings WHERE enterprise_blind_id = ? AND status IN ('approved', 'active') AND unit_id = ?`
        : `SELECT user_blind_id FROM whitedesk_user_bindings WHERE enterprise_blind_id = ? AND status IN ('approved', 'active')`;
      const uBinds = isSpecificOrg ? [requestedEnt, orgFilter] : [requestedEnt];
      const { results: uRows } = await db.prepare(uQuery).bind(...uBinds).all<any>();
      for (const r of uRows || []) {
        if (r.user_blind_id) memberSet.add(String(r.user_blind_id).toLowerCase());
      }

      const aQuery = isSpecificOrg
        ? `SELECT COALESCE(blind_id, white_id) AS bid FROM whitedesk_admins WHERE enterprise_blind_id = ? AND is_active = 1 AND (unit_id = ? OR unit_id = 'all' OR unit_id = 'default')`
        : `SELECT COALESCE(blind_id, white_id) AS bid FROM whitedesk_admins WHERE enterprise_blind_id = ? AND is_active = 1`;
      const { results: aRows } = await db.prepare(aQuery).bind(...uBinds).all<any>();
      for (const r of aRows || []) {
        if (r.bid) memberSet.add(String(r.bid).toLowerCase());
      }

      return jsonRes({ success: true, members: Array.from(memberSet) }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || '');
      const targetUser = normalizeOrDeriveBlindId(String(body.user_blind_id || ''));
      const targetEnt = String(body.enterprise_blind_id || caller.adminEnterpriseBlindId || '').trim();
      if (!targetUser || !canCallerAccessTenant(caller, targetEnt, true)) {
        return jsonRes({ success: false, error: 'Forbidden' }, 403, corsHeaders);
      }

      if (action === 'delete') {
        // Same rule as the ticket menu: deleting a user belongs to the Global Admin (or the founder in TheWhite)
        if (!canCallerManageTenant(caller, targetEnt)) {
          return jsonRes({ success: false, error: 'Forbidden: Global Admin or Founder required' }, 403, corsHeaders);
        }
        const result = await removeUserFromEnterprise(db, targetUser, targetEnt);
        if (result === 'is_admin') {
          return jsonRes({ success: false, error: 'Revoke the admin authority first' }, 409, corsHeaders);
        }
        if (result === 'other_enterprise') {
          return jsonRes({ success: false, error: 'User belongs to another enterprise' }, 403, corsHeaders);
        }
        if (result.attachmentKeys.length > 0) await burnAttachments?.(result.attachmentKeys);
        onAuthorityChanged?.({ enterpriseId: targetEnt, people: [targetUser] });
        return jsonRes({ success: true }, 200, corsHeaders);
      }
      if (action === 'block') {
        const blocked = await db
          .prepare(
            `INSERT INTO whitedesk_user_bindings (user_blind_id, enterprise_blind_id, status, created_at)
             VALUES (?, ?, 'blocked', ?)
             ON CONFLICT(user_blind_id) DO UPDATE SET status = 'blocked'
             WHERE whitedesk_user_bindings.enterprise_blind_id = excluded.enterprise_blind_id`
          )
          .bind(targetUser, targetEnt, Date.now())
          .run();
        if (!Number(blocked.meta?.changes || 0)) {
          return jsonRes({ success: false, error: 'User belongs to another enterprise' }, 403, corsHeaders);
        }
        return jsonRes({ success: true }, 200, corsHeaders);
      }
      if (action === 'reassign') {
        const cleanOrg = String(body.unit_id || body.org_id || 'default').trim();
        const cleanApp = String(body.app_id || 'whitedesk').trim();
        // Moving to another unit never brings a deleted user back and never takes one from another enterprise
        const moved = await db
          .prepare(
            `INSERT INTO whitedesk_user_bindings (user_blind_id, enterprise_blind_id, unit_id, app_id, status, created_at)
             VALUES (?, ?, ?, ?, 'approved', ?)
             ON CONFLICT(user_blind_id) DO UPDATE SET unit_id = excluded.unit_id, app_id = excluded.app_id, status = 'approved'
             WHERE whitedesk_user_bindings.enterprise_blind_id = excluded.enterprise_blind_id
               AND whitedesk_user_bindings.status <> 'removed'`
          )
          .bind(targetUser, targetEnt, cleanOrg, cleanApp, Date.now())
          .run();
        if (!Number(moved.meta?.changes || 0)) {
          return jsonRes({ success: false, error: 'User is not a member of this enterprise' }, 409, corsHeaders);
        }
        onAuthorityChanged?.({ enterpriseId: targetEnt, people: [targetUser] });
        return jsonRes({ success: true }, 200, corsHeaders);
      }
    }
  }

  // 4.6 App Requests & SDK Bridges (`/api/station/app-requests`, `/api/station/bridges`)
  if (path === '/api/station/app-requests') {
    const ownEnt = String(caller.effectiveEnterpriseBlindId || '').trim();
    if (!ownEnt) return jsonRes({ success: false, error: 'Caller belongs to no enterprise' }, 403, corsHeaders);
    if (method === 'GET') {
      const checkApp = url.searchParams.get('app_id');
      if (checkApp) {
        const cleanApp = checkApp.trim().toLowerCase();
        const appExists = await db
          .prepare('SELECT app_id FROM whitedesk_apps WHERE enterprise_blind_id = ? AND app_id = ?')
          .bind(ownEnt, cleanApp)
          .first<any>();
        if (appExists) return jsonRes({ success: true, status: 'registered' }, 200, corsHeaders);
        const reqRow = await db
          .prepare('SELECT status FROM whitedesk_app_requests WHERE enterprise_blind_id = ? AND app_id = ?')
          .bind(ownEnt, cleanApp)
          .first<any>();
        return jsonRes(
          { success: true, status: reqRow?.status ? String(reqRow.status) : 'unregistered' },
          200,
          corsHeaders
        );
      }
      if (!canCallerManageTenant(caller, ownEnt)) {
        return jsonRes({ success: false, error: 'Global Admin required' }, 403, corsHeaders);
      }
      const { results } = await db
        .prepare("SELECT * FROM whitedesk_app_requests WHERE enterprise_blind_id = ? AND status = 'pending' ORDER BY created_at ASC")
        .bind(ownEnt)
        .all<any>();
      return jsonRes({ success: true, requests: results || [] }, 200, corsHeaders);
    }

    if (method === 'POST') {
      const action = String(body.action || 'submit');
      const cleanApp = String(body.app_id || '').trim().toLowerCase();
      if (!cleanApp) return jsonRes({ success: false, error: 'app_id required' }, 400, corsHeaders);
      const now = Date.now();

      if (action === 'submit') {
        await db
          .prepare(
            `INSERT INTO whitedesk_app_requests (enterprise_blind_id, app_id, app_name, description, requestor_id, status, created_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?)
             ON CONFLICT(enterprise_blind_id, app_id) DO UPDATE SET app_name = excluded.app_name, description = excluded.description, status = 'pending'`
          )
          .bind(ownEnt, cleanApp, String(body.app_name || cleanApp), String(body.description || ''), caller.blindId, now)
          .run();
        return jsonRes({ success: true }, 200, corsHeaders);
      }

      if (!canCallerManageTenant(caller, ownEnt)) {
        return jsonRes({ success: false, error: 'Global Admin required' }, 403, corsHeaders);
      }
      const status = action === 'approve' ? 'approved' : 'rejected';
      const reviewed = await db
        .prepare('UPDATE whitedesk_app_requests SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE enterprise_blind_id = ? AND app_id = ?')
        .bind(status, now, caller.blindId, ownEnt, cleanApp)
        .run();
      if (!Number(reviewed.meta?.changes || 0)) {
        return jsonRes({ success: false, error: 'Request not found' }, 404, corsHeaders);
      }
      if (action === 'approve') {
        await db
          .prepare(
            `INSERT INTO whitedesk_apps (app_id, enterprise_blind_id, name, is_active, created_at)
             VALUES (?, ?, ?, 1, ?)
             ON CONFLICT(enterprise_blind_id, app_id) DO UPDATE SET is_active = 1`
          )
          .bind(cleanApp, ownEnt, cleanApp, now)
          .run();
      }
      return jsonRes({ success: true, status }, 200, corsHeaders);
    }
  }

  if (path === '/api/station/bridges') {
    const targetEnt = String(
      (method === 'GET' ? url.searchParams.get('enterprise_blind_id') : body.enterprise_blind_id) ||
        caller.adminEnterpriseBlindId ||
        ''
    ).trim();
    if (!canCallerManageTenant(caller, targetEnt)) {
      return jsonRes({ success: false, error: 'Forbidden' }, 403, corsHeaders);
    }
    if (method === 'GET') {
      const { results } = await db
        .prepare(
          'SELECT id, bridge_key, unit_id, app_name, created_at FROM whitedesk_sdk_bridges WHERE enterprise_blind_id = ? AND is_active = 1 ORDER BY created_at DESC'
        )
        .bind(targetEnt)
        .all<any>();
      return jsonRes({ success: true, bridges: results || [] }, 200, corsHeaders);
    }
    if (method === 'POST') {
      if (body.action === 'revoke') {
        const keyOrApp = String(body.bridge_key || '').trim();
        await db.batch([
          db
            .prepare('DELETE FROM whitedesk_sdk_bridges WHERE enterprise_blind_id = ? AND bridge_key = ?')
            .bind(targetEnt, keyOrApp),
          db
            .prepare('DELETE FROM whitedesk_apps WHERE enterprise_blind_id = ? AND (app_id = ? OR name = ?)')
            .bind(targetEnt, keyOrApp, keyOrApp),
        ]);
        return jsonRes({ success: true }, 200, corsHeaders);
      }
      const bridgeKey = `wd_sdk_${csprngHex(26)}`;
      const now = Date.now();
      const appName = String(body.app_name || 'External App').trim().slice(0, 80);
      const appId = `app_${bridgeKey.substring(7, 19)}`;
      await db.batch([
        db
          .prepare(
            `INSERT INTO whitedesk_sdk_bridges (bridge_key, enterprise_blind_id, unit_id, app_name, created_at, is_active)
             VALUES (?, ?, ?, ?, ?, 1)`
          )
          .bind(bridgeKey, targetEnt, body.unit_id || body.org_id || null, appName, now),
        db
          .prepare(
            `INSERT INTO whitedesk_apps (app_id, enterprise_blind_id, name, is_active, created_at)
             VALUES (?, ?, ?, 1, ?)
             ON CONFLICT(enterprise_blind_id, app_id) DO NOTHING`
          )
          .bind(appId, targetEnt, appName, now),
      ]);
      return jsonRes({ success: true, bridge_key: bridgeKey }, 200, corsHeaders);
    }
  }

  // 4.7 Ticket Ratings (`/api/tickets/ratings`)
  if (path === '/api/tickets/ratings') {
    if (method === 'POST') {
      const ticketId = String(body.ticket_id || '').trim();
      const entId = String(body.enterprise_blind_id || caller.effectiveEnterpriseBlindId || '').trim();
      const adminId = normalizeOrDeriveBlindId(String(body.admin_blind_id || '')) || String(body.admin_blind_id || '').trim();
      const score = Math.max(1, Math.min(5, Math.round(Number(body.score || 5))));
      const note = body.feedback_note ? String(body.feedback_note).trim().slice(0, 250) : null;
      if (!ticketId || !entId) {
        return jsonRes({ success: false, error: 'ticket_id and enterprise_blind_id required' }, 400, corsHeaders);
      }
      // Only a member rates, only an admin of the same enterprise is rated, and nobody rates himself
      const rated = canCallerAccessTenant(caller, entId, false) && adminId !== caller.blindId
        ? await db
            .prepare('SELECT 1 AS ok FROM whitedesk_admins WHERE (blind_id = ? OR white_id = ?) AND enterprise_blind_id = ?')
            .bind(adminId, adminId, entId)
            .first()
        : null;
      if (!rated) return jsonRes({ success: false, error: 'Forbidden' }, 403, corsHeaders);
      await db
        .prepare(
          `INSERT INTO whitedesk_ticket_ratings (ticket_id, enterprise_blind_id, admin_blind_id, score, feedback_note, unit_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(enterprise_blind_id, ticket_id) DO UPDATE SET score = excluded.score, feedback_note = excluded.feedback_note`
        )
        .bind(ticketId, entId, adminId, score, note, body.unit_id || body.org_id || null, Date.now())
        .run();
      return jsonRes({ success: true }, 200, corsHeaders);
    }

    if (method === 'GET') {
      const requestedEnt = resolveListEnterprise(caller, url.searchParams.get('enterprise_blind_id'));
      if (!canCallerAccessTenant(caller, requestedEnt, true)) {
        return jsonRes({ success: false, error: 'Forbidden' }, 403, corsHeaders);
      }
      const [ratingsRes, adminsRes] = await Promise.all([
        db
              .prepare(
                'SELECT admin_blind_id, score, feedback_note, unit_id, created_at FROM whitedesk_ticket_ratings WHERE enterprise_blind_id = ? ORDER BY created_at DESC'
              )
              .bind(requestedEnt)
              .all<any>(),
        db
              .prepare(
                'SELECT white_id, blind_id, alias, role, is_active FROM whitedesk_admins WHERE enterprise_blind_id = ?'
              )
              .bind(requestedEnt)
              .all<any>(),
      ]);
      return jsonRes(
        {
          success: true,
          ratings: ratingsRes.results || [],
          admins: adminsRes.results || [],
        },
        200,
        corsHeaders
      );
    }
  }

  return jsonRes({ success: false, error: 'Endpoint not found' }, 404, corsHeaders);
}
