import { SafeSecureStore } from '../storageService';
import { CryptoService } from '../cryptoService';
import {
  WhiteDeskCrypto,
  signAdminAuthorityCert,
  isValidP256PublicKey,
  csprngHex,
} from '../../whitedesk-sdk';
import { apiClient } from '../apiClient';
import { keystoreTicketVault } from '../keystoreTicketVault';
import { signedApiFetch, generateCosmoAlias, _roleCache, invalidateHelpDeskRoleCache } from './db';
import { STORAGE_KEYS, CURRENT_APP_ID, HelpDeskTicket, HelpDeskMessage } from './types';
import { helpDeskStationService } from './helpDeskStationService';
import {
  emitAuthorityChange,
  getPendingAuthorityPush,
  isAuthorityCheckDue,
  noteAuthorityAttempt,
  noteAuthorityChecked,
  AuthorityRole,
} from './authorityCheckPolicy';
import { wipeRemovedMembership } from './membershipWipe';
import { announceHarvestWork } from '../harvest/harvestWork';
import { i18nService } from '../i18nService';

type AuthoritySyncResult = {
  role: AuthorityRole;
  adminEnterpriseBlindId: string | null;
  adminEnterpriseName: string | null;
  userEnterpriseBlindId: string | null;
  userEnterpriseName: string | null;
  reencryptRequests: Array<{
    id: string;
    ticket_id: string;
    needs_reencrypt_for: string;
    new_recipient_pub_key?: string | null;
  }>;
};

let authoritySyncInFlight: Promise<AuthoritySyncResult | null> | null = null;
/** A phone without an enterprise asks once per app start, not on every screen refresh. */
let askedForMissingEnterprise = false;

const toAuthorityRole = (raw?: string | null): AuthorityRole =>
  raw === 'master' ? 'founder' : raw === 'founder' || raw === 'global_admin' || raw === 'admin' ? raw : 'none';

/**
 * WhiteDesk Auth & Identity Service (Phase 1–3 Signed Authority Edition)
 * - Every device identity is strictly derived from its 12-word BIP-39 mnemonic (P-256 keypair).
 * - Roles are authoritatively verified via signed `GET /api/auth/me` (Y3 fix: revoked admins drop immediately).
 * - All code claims (`tw_founder_`, `ga_cosmos_`, `adm_oper_`, `usr_div_`, `wd_prof_`) route through
 *   the single atomic server endpoint `POST /api/codes/claim` (O5 / O6 / O7 / O8 / Y5 / Y7).
 */
export const helpDeskAuthService = {
  async getOwnWhiteId(): Promise<string> {
    try {
      const id = await CryptoService.getWhiteId();
      if (id && id.startsWith('blind_')) return id;
    } catch {}
    const stored = await SafeSecureStore.getItemAsync(STORAGE_KEYS.OWN_WHITE_ID);
    if (stored && /^blind_[0-9a-f]{32}$/.test(stored.trim().toLowerCase())) {
      return stored.trim().toLowerCase();
    }
    return 'anonymous';
  },

  async getSavedAdminKey(): Promise<string | null> {
    const key = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_KEY);
    if (key) return key;
    return await SafeSecureStore.getItemAsync(STORAGE_KEYS.LEGACY_ADMIN_KEY);
  },

  async setSavedAdminKey(key: string | null): Promise<void> {
    if (key) {
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_KEY, key);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.LEGACY_ADMIN_KEY, key);
    } else {
      await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_KEY);
      await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.LEGACY_ADMIN_KEY);
    }
  },

  /**
   * Authoritative server sync (`GET /api/auth/me`):
   * - Updates local SecureStore role immediately (drops revoked admins on the spot — Y3!).
   * - Erases the enterprise from the phone when the server says it deleted this user.
   * - Returns any pending re-encryption requests for rotated Founder/Global Admin (Section 7.4).
   * Calls at the same moment share one request.
   */
  syncAuthoritativeRoleFromServer(): Promise<AuthoritySyncResult | null> {
    if (!authoritySyncInFlight) {
      authoritySyncInFlight = this.readAuthorityFromServer().finally(() => {
        authoritySyncInFlight = null;
      });
    }
    return authoritySyncInFlight;
  },

  async readAuthorityFromServer(): Promise<AuthoritySyncResult | null> {
    try {
      const ownId = await CryptoService.getWhiteId();
      if (!ownId) return null;
      noteAuthorityAttempt();
      const pushAt = await getPendingAuthorityPush();
      const storedRole = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ROLE);

      const res = await signedApiFetch<any>('/api/auth/me', { method: 'GET' });
      if (!res.ok || !res.data?.success) return null;

      const data = res.data;
      const serverRole = (['founder', 'global_admin', 'admin'].includes(data.role)
        ? data.role
        : 'none') as 'founder' | 'global_admin' | 'admin' | 'none';

      if (serverRole === 'none') {
        // Y3: Server says we are NOT an active admin -> immediately drop local admin privileges!
        await Promise.all([
          SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME),
          SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID),
          SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_WHITE_ID),
          SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ORG_PUB),
          SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, 'none'),
        ]);
      } else {
        await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, serverRole);
        await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_WHITE_ID, ownId);
        if (data.admin_enterprise?.enterprise_blind_id) {
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID,
            String(data.admin_enterprise.enterprise_blind_id)
          );
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID,
            String(data.admin_enterprise.enterprise_blind_id)
          );
        }
        if (data.admin_enterprise?.name) {
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.ADMIN_ENTERPRISE_NAME,
            String(data.admin_enterprise.name)
          );
        }
        if (data.admin_enterprise?.unit_id) {
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.ADMIN_ORG_ID,
            String(data.admin_enterprise.unit_id)
          );
        }
      }

      if (data.user_enterprise?.enterprise_blind_id) {
        await SafeSecureStore.setItemAsync(
          STORAGE_KEYS.USER_ORG_BLIND_ID,
          String(data.user_enterprise.enterprise_blind_id)
        );
        if (data.user_enterprise.name) {
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.USER_ENTERPRISE_NAME,
            String(data.user_enterprise.name)
          );
        }
        if (data.user_enterprise.unit_id) {
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.USER_ORG_ID,
            String(data.user_enterprise.unit_id)
          );
        }
        if (data.user_enterprise.org_pub) {
          await SafeSecureStore.setItemAsync(
            STORAGE_KEYS.USER_ORG_PUB,
            String(data.user_enterprise.org_pub)
          );
        }
      }

      await this.reconcileAlias(String(data.alias || '').trim());

      if (data.unit_name) await SafeSecureStore.setItemAsync(STORAGE_KEYS.UNIT_NAME, String(data.unit_name));
      else await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.UNIT_NAME);

      _roleCache[ownId] = { role: serverRole, ts: Date.now() };
      const removedFrom = data.removed_from_enterprise ? String(data.removed_from_enterprise) : '';
      const wiped = removedFrom ? await wipeRemovedMembership(removedFrom, ownId.toLowerCase()) : false;
      await noteAuthorityChecked(ownId, pushAt);

      // The first answer on a new phone is not a change
      const previousRole = toAuthorityRole(storedRole);
      if (wiped || (storedRole && previousRole !== serverRole)) {
        emitAuthorityChange({
          previousRole,
          role: serverRole,
          enterpriseBlindId:
            data.admin_enterprise?.enterprise_blind_id || data.user_enterprise?.enterprise_blind_id || null,
          enterpriseName: data.admin_enterprise?.name || data.user_enterprise?.name || null,
          removedFromEnterprise: wiped ? removedFrom : null,
        });
      }

      // Not awaited: handing over or collecting tickets can take minutes
      if (data.harvest && !wiped) void announceHarvestWork(data.harvest);

      const reencryptRequests = Array.isArray(data.reencrypt_requests) ? data.reencrypt_requests : [];
      if (reencryptRequests.length > 0) {
        void this.processPendingReencryptRequests(reencryptRequests);
      }

      return {
        role: serverRole,
        adminEnterpriseBlindId: data.admin_enterprise?.enterprise_blind_id || null,
        adminEnterpriseName: data.admin_enterprise?.name || null,
        userEnterpriseBlindId: data.user_enterprise?.enterprise_blind_id || null,
        userEnterpriseName: data.user_enterprise?.name || null,
        reencryptRequests,
      };
    } catch (e) {
      console.warn('[HelpDeskAuthService] syncAuthoritativeRoleFromServer warning:', e);
      return null;
    }
  },

  /**
   * Section 7.4: When Founder or Global Admin rotates, pending tickets addressed to the old admin
   * are flagged `needs_reencrypt_for = newAdminBlindId`. The sender device re-seals from its local
   * `desk.db` to the new admin's verified P-256 public key and sends it; server deletes the old row
   * only after the new sealed row arrives.
   */
  async processPendingReencryptRequests(
    requests: Array<{
      id: string;
      ticket_id: string;
      needs_reencrypt_for: string;
      new_recipient_pub_key?: string | null;
    }>
  ): Promise<void> {
    try {
      const ownBlindId = await this.getOwnWhiteId();
      if (!ownBlindId || ownBlindId === 'anonymous') return;
      const tickets = await keystoreTicketVault.getTickets();

      for (const req of requests) {
        try {
          const targetTicket = tickets.find((t) => t.id === req.ticket_id);
          if (!targetTicket || !req.needs_reencrypt_for) continue;
          const msgs = await keystoreTicketVault.getMessages(req.ticket_id);
          const firstMsg = msgs[0] || null;
          const updatedTicket = {
            ...targetTicket,
            assigned_admin_blind_id: req.needs_reencrypt_for,
            updated_at: Date.now(),
          };
          const payload = JSON.stringify({
            type: 'ticket_header',
            ticket: { ...updatedTicket, attachment_data: null },
            initial_message: firstMsg ? { ...firstMsg, attachment_data: null } : undefined,
          });
          const sendRes = await apiClient.sendRelayMessage({
            ticket_id: req.ticket_id,
            recipient_blind_id: req.needs_reencrypt_for,
            recipient_pub_key: req.new_recipient_pub_key || undefined,
            sender_blind_id: ownBlindId,
            encrypted_payload: payload,
            enterprise_blind_id: targetTicket.enterprise_blind_id || undefined,
            replaces_message_id: req.id,
          });
          if (sendRes.success) {
            await keystoreTicketVault.upsertTicket(updatedTicket);
          }
        } catch {}
      }
    } catch {}
  },

  /**
   * Own role only (never another person's): local read, server once in 24 hours or after a silent push.
   */
  async getAdminRole(
    ownWhiteId: string,
    forceServer: boolean = false
  ): Promise<'founder' | 'global_admin' | 'admin' | 'none'> {
    try {
      if (!ownWhiteId || ownWhiteId === 'anonymous') return 'none';
      const cleanId = ownWhiteId.trim().toLowerCase();
      const cached = _roleCache[cleanId];
      if (!forceServer && cached && Date.now() - cached.ts < 30_000) {
        return cached.role;
      }

      if (forceServer) {
        const synced = await this.syncAuthoritativeRoleFromServer();
        if (synced) return synced.role;
      }

      const stored = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ROLE);
      const due = await isAuthorityCheckDue(cleanId);
      if (!stored) {
        // New phone: nothing is stored yet, so the first answer has to come from the server
        const synced = due ? await this.syncAuthoritativeRoleFromServer() : null;
        return synced?.role || 'none';
      }
      const localRole = toAuthorityRole(stored);
      _roleCache[cleanId] = { role: localRole, ts: Date.now() };
      // The app never waits for this: a change arrives through `onAuthorityChange`
      if (due) void this.syncAuthoritativeRoleFromServer();
      return localRole;
    } catch {
      return 'none';
    }
  },

  async checkIfAdmin(ownWhiteId: string): Promise<boolean> {
    const role = await this.getAdminRole(ownWhiteId);
    return role !== 'none';
  },

  async getUserEnterprise(
    ownWhiteId?: string,
    localOnly: boolean = false
  ): Promise<{
    enterpriseBlindId: string | null;
    orgPub: string | null;
    enterpriseName: string | null;
    orgId: string | null;
  }> {
    let enterpriseBlindId = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID);
    let orgPub = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_PUB);
    let enterpriseName = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME);
    let orgId = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_ID);

    if ((!enterpriseBlindId || !orgId) && !localOnly && !askedForMissingEnterprise) {
      askedForMissingEnterprise = true;
      const synced = await this.syncAuthoritativeRoleFromServer();
      if (synced?.userEnterpriseBlindId) {
        enterpriseBlindId = synced.userEnterpriseBlindId;
        enterpriseName = synced.userEnterpriseName;
        orgId = (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_ID)) || 'default';
        orgPub = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_PUB);
      }
    }

    return { enterpriseBlindId, orgPub, enterpriseName, orgId };
  },

  async getAdminEnterprise(
    ownWhiteId?: string,
    localOnly: boolean = false
  ): Promise<{
    enterpriseBlindId: string | null;
    orgPub: string | null;
    enterpriseName: string | null;
    orgId: string | null;
  }> {
    let enterpriseBlindId = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID);
    let orgPub = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ORG_PUB);
    let enterpriseName = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME);
    let orgId = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ORG_ID);

    if ((!enterpriseBlindId || !orgId) && !localOnly && !askedForMissingEnterprise) {
      askedForMissingEnterprise = true;
      const synced = await this.syncAuthoritativeRoleFromServer();
      if (synced?.adminEnterpriseBlindId) {
        enterpriseBlindId = synced.adminEnterpriseBlindId;
        enterpriseName = synced.adminEnterpriseName;
        orgId = (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ORG_ID)) || 'all';
        orgPub = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ORG_PUB);
      }
    }

    return { enterpriseBlindId, orgPub, enterpriseName, orgId };
  },

  /**
   * Local SecureStore cache update after server-verified `/api/enterprises/create` completes.
   * NEVER writes directly to D1 via SQL.
   */
  async bindGlobalAdminLocally(params: {
    ownWhiteId: string;
    enterpriseBlindId: string;
    enterpriseName: string;
    alias?: string;
  }): Promise<void> {
    const alias = params.alias || i18nService.t('provisioning.role_global_admin');
    const id = await CryptoService.ensureDeviceIdentity();
    await Promise.all([
      SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, 'global_admin'),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID, params.enterpriseBlindId),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME, params.enterpriseName),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_WHITE_ID, id.blindId),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.CUSTOM_ALIAS, alias),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID, params.enterpriseBlindId),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID, params.enterpriseBlindId),
      SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME, params.enterpriseName),
    ]);
    invalidateHelpDeskRoleCache();
  },

  async suggestAdminAlias(role: string = 'operator'): Promise<string> {
    return generateCosmoAlias(role);
  },

  async getAdminAlias(ownWhiteId: string): Promise<string> {
    try {
      const customAlias = await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS);
      if (customAlias) return customAlias;
      const cached = await SafeSecureStore.getItemAsync('admin_alias_' + ownWhiteId);
      if (cached) return cached;
    } catch {}
    return i18nService.t('helpdesk.admin_role_short');
  },

  async getCustomAlias(): Promise<string | null> {
    try {
      return await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS);
    } catch {
      return null;
    }
  },

  async setCustomAlias(_ownWhiteId: string, alias: string, _isAdmin: boolean): Promise<void> {
    const cleanAlias = alias.trim();
    if (cleanAlias) await SafeSecureStore.setItemAsync(STORAGE_KEYS.CUSTOM_ALIAS, cleanAlias);
    else await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.CUSTOM_ALIAS);
    await SafeSecureStore.setItemAsync(STORAGE_KEYS.ALIAS_UNSENT, '1');
    await this.sendUnsentAlias();
  },

  /** A name saved without a connection is sent later, together with the other waiting work. */
  async sendUnsentAlias(): Promise<void> {
    try {
      if (!(await SafeSecureStore.getItemAsync(STORAGE_KEYS.ALIAS_UNSENT))) return;
      const alias = (await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS)) || '';
      const res = await signedApiFetch('/api/auth/alias', { method: 'POST', body: { alias } });
      const current = (await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS)) || '';
      if (res.ok && current === alias) await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ALIAS_UNSENT);
    } catch {}
  },

  /** A new phone gets the saved name back; a name only this phone knows is sent to the server. */
  async reconcileAlias(serverAlias: string): Promise<void> {
    const isLegacyPlaceholder = (v: string | null | undefined) => {
      const n = String(v || '').trim().toLowerCase();
      return n === 'user' || n === 'whitecosmos' || n === 'white cosmos';
    };
    const unsent = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ALIAS_UNSENT);
    if (!unsent && serverAlias && !isLegacyPlaceholder(serverAlias)) {
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.CUSTOM_ALIAS, serverAlias);
      return;
    }
    const localAlias = await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS);
    if (isLegacyPlaceholder(localAlias)) {
      await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.CUSTOM_ALIAS);
      await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ALIAS_UNSENT);
      return;
    }
    if (!unsent) {
      if (!localAlias) return;
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ALIAS_UNSENT, '1');
    }
    await this.sendUnsentAlias();
  },

  async claimAdmin(_ownWhiteId: string, adminKey: string): Promise<boolean> {
    const res = await this.handleAdminClaimCommand(_ownWhiteId, adminKey);
    return res.success;
  },

  async getAdminWhiteId(): Promise<string> {
    try {
      const ent = await this.getUserEnterprise(undefined, true);
      const targetEnt = ent.enterpriseBlindId || (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID));
      if (targetEnt) {
        const roster = await apiClient.fetchAdminRoster(targetEnt);
        const founder = roster.find((a) => a.role === 'founder') || roster[0];
        if (founder?.blind_id) return String(founder.blind_id).toLowerCase();
      }
    } catch {}
    return 'blind_thewhite_root';
  },

  /**
   * Single Unified Code Claim Entrypoint (O5):
   * Both `handleAdminClaimCommand`, `handleUserJoinCommand` (for usr_div_/usr_acc_),
   * `handleProfilePasskeyClaim` (`wd_prof_`), and `claimUnifiedHash` call `POST /api/codes/claim`
   * with this device's own mnemonic-derived P-256 signature.
   */
  async claimCodeViaServer(rawInput: string): Promise<{
    success: boolean;
    role?: 'founder' | 'global_admin' | 'admin' | 'user';
    enterpriseName?: string;
    enterpriseBlindId?: string;
    orgId?: string;
    appId?: string;
    alias?: string;
    adminBlindId?: string;
    errorCode?: string;
    message: string;
  }> {
    const trimmed = (rawInput || '').trim();
    if (!trimmed) {
      return { success: false, message: i18nService.t('auth_service.invalid_key_or_hash') };
    }

    const identity = await CryptoService.ensureDeviceIdentity();
    const res = await signedApiFetch<any>('/api/codes/claim', {
      method: 'POST',
      body: { code: trimmed },
    });

    if (!res.ok || !res.data?.success) {
      const code = res.data?.errorCode || '';
      let msg = i18nService.t('license_service.identity_code_not_found');
      if (code === 'CODE_EXPIRED') msg = i18nService.t('license_service.access_key_trial_expired');
      else if (code === 'CODE_ALREADY_USED') msg = i18nService.t('license_service.access_key_already_used');
      else if (code === 'PROFILE_IDENTITY_MISMATCH' || code === 'PROFILE_ROLE_REVOKED') {
        msg = i18nService.t('auth_service.invalid_profile_recovery_key');
      } else if (res.error) {
        msg = res.error;
      }
      return { success: false, errorCode: code, message: msg };
    }

    const d = res.data;
    const role = d.role as 'founder' | 'global_admin' | 'admin' | 'user';
    const entBlind = String(d.enterprise_blind_id || '');
    const entName = String(d.enterprise_name || i18nService.t('auth_service.default_enterprise_name'));
    const orgId = String(d.unit_id || 'default');
    const alias = String(d.alias || '');

    await SafeSecureStore.setItemAsync(STORAGE_KEYS.OWN_WHITE_ID, identity.blindId);
    await SafeSecureStore.setItemAsync('inwhite_is_registered', 'true');

    if (role === 'founder' || role === 'global_admin' || role === 'admin') {
      await Promise.all([
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, role),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID, entBlind),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID, entBlind),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID, entBlind),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME, entName),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME, entName),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ORG_ID, orgId),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_ID, orgId),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_WHITE_ID, identity.blindId),
        alias ? SafeSecureStore.setItemAsync(STORAGE_KEYS.CUSTOM_ALIAS, alias) : Promise.resolve(),
      ]);
    } else {
      await Promise.all([
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, 'none'),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID, entBlind),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID, entBlind),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_ID, orgId),
        SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME, entName),
      ]);
    }

    try {
      const { NotificationService } = require('../notificationService');
      const { voiceCallService } = require('../voice');
      NotificationService.setOwnTenantId(entBlind);
      NotificationService.setOwnOrgId(orgId);
      voiceCallService.setActiveEnterpriseBlindId(entBlind);
      voiceCallService.setActiveOrgId(orgId);
    } catch {}

    invalidateHelpDeskRoleCache();

    const successMsg =
      role === 'founder'
        ? i18nService.t('license_service.founder_verified_success')
        : role === 'global_admin'
        ? i18nService.t('license_service.global_admin_verified_success', { tenantName: entName })
        : role === 'admin'
        ? i18nService.t('license_service.admin_verified_success', { tenantName: entName })
        : i18nService.t('license_service.user_verified_success', { tenantName: entName });

    return {
      success: true,
      role,
      enterpriseName: entName,
      enterpriseBlindId: entBlind,
      orgId,
      appId: String(d.app_id || CURRENT_APP_ID),
      alias,
      adminBlindId: identity.blindId,
      message: successMsg,
    };
  },

  async handleAdminClaimCommand(
    _ownWhiteId: string,
    keyOrHashInput: string
  ): Promise<{
    success: boolean;
    alreadyClaimed?: boolean;
    message: string;
    role?: 'founder' | 'global_admin' | 'admin';
    enterpriseName?: string;
    appName?: string;
    orgPub?: string;
    enterpriseBlindId?: string;
    adminBlindId?: string;
  }> {
    const res = await this.claimCodeViaServer(keyOrHashInput);
    return {
      success: res.success,
      role: res.role === 'user' ? undefined : res.role,
      enterpriseName: res.enterpriseName,
      enterpriseBlindId: res.enterpriseBlindId,
      adminBlindId: res.adminBlindId,
      message: res.message,
    };
  },

  async handleUserJoinCommand(
    _ownWhiteId: string,
    keyOrHashInput: string
  ): Promise<{
    success: boolean;
    message: string;
    enterpriseName?: string;
    enterpriseBlindId?: string;
    orgPub?: string;
    appId?: string;
  }> {
    const input = (keyOrHashInput || '').trim();
    if (!input) {
      return { success: false, message: i18nService.t('auth_service.provide_valid_org_key_or_user_hash') };
    }

    if (input.startsWith('usr_div_') || input.startsWith('usr_acc_') || /[?&]hash=usr_/i.test(input)) {
      const res = await this.claimCodeViaServer(input);
      return {
        success: res.success,
        enterpriseName: res.enterpriseName,
        enterpriseBlindId: res.enterpriseBlindId,
        appId: res.appId,
        message: res.message,
      };
    }

    // Org Public Key join request -> goes to pending approval queue on server
    const res = await signedApiFetch<any>('/api/auth/join-org', {
      method: 'POST',
      body: { org_key: input },
    });
    if (!res.ok || !res.data?.success) {
      return { success: false, message: i18nService.t('auth_service.org_key_not_found') };
    }
    const entName = String(res.data.enterprise_name || i18nService.t('auth_service.default_enterprise_name'));
    const entBlind = String(res.data.enterprise_blind_id || '');
    const orgPub = String(res.data.org_pub || '');
    await SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID, entBlind);
    await SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_PUB, orgPub);
    await SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME, entName);
    return {
      success: true,
      enterpriseName: entName,
      enterpriseBlindId: entBlind,
      orgPub,
      appId: CURRENT_APP_ID,
      message: i18nService.t('auth_service.user_join_request_sent', { enterpriseName: entName }),
    };
  },

  /** What the Profile window shows: the person's own enterprise and unit, as last told by the server. */
  async getOwnMembership(isAdmin: boolean): Promise<{ enterpriseName: string | null; unitName: string | null }> {
    const [adminEnterprise, userEnterprise, unitName] = await Promise.all([
      SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME),
      SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME),
      SafeSecureStore.getItemAsync(STORAGE_KEYS.UNIT_NAME),
    ]);
    return { enterpriseName: (isAdmin && adminEnterprise) || userEnterprise, unitName };
  },

  async handleProfilePasskeyClaim(
    _ownWhiteId: string,
    passkey: string
  ): Promise<{
    success: boolean;
    type: 'founder' | 'global_admin' | 'admin' | 'user' | 'unknown';
    message: string;
    enterpriseName?: string;
    enterpriseBlindId?: string;
    restoredBlindId?: string;
  }> {
    const res = await this.claimCodeViaServer(passkey);
    return {
      success: res.success,
      type: (res.role || 'unknown') as any,
      enterpriseName: res.enterpriseName,
      enterpriseBlindId: res.enterpriseBlindId,
      restoredBlindId: res.adminBlindId,
      message: res.message,
    };
  },

  async verifyAndConsumeWhiteDeskQr(
    rawQrData: string,
    ownWhiteId: string
  ): Promise<{
    success: boolean;
    type: 'founder' | 'global_admin' | 'admin' | 'user' | 'desktop_pair' | 'unknown';
    message: string;
    enterpriseName?: string;
  }> {
    const raw = String(rawQrData || '').trim();
    if (!raw) {
      return { success: false, type: 'unknown', message: i18nService.t('auth_service.qr_code_empty') };
    }

    let hash = raw;
    const hashMatch = raw.match(/[?&]hash=([a-zA-Z0-9_\-\.]+)/i);
    if (hashMatch && hashMatch[1]) {
      hash = hashMatch[1].trim();
    } else {
      const cmdMatch = raw.match(/^(?:admin|user|desktop)\s+([a-zA-Z0-9_\-\.]+)/i);
      if (cmdMatch && cmdMatch[1]) {
        hash = cmdMatch[1].trim();
      }
    }

    if (
      hash.startsWith('wd_prof_') ||
      hash.startsWith('tw_founder_') ||
      hash.startsWith('ga_cosmos_') ||
      hash.startsWith('adm_oper_') ||
      hash.startsWith('adm_rec_') ||
      hash.startsWith('usr_div_') ||
      hash.startsWith('usr_acc_')
    ) {
      const res = await this.claimCodeViaServer(hash);
      return {
        success: res.success,
        type: (res.role || 'unknown') as any,
        message: res.message,
        enterpriseName: res.enterpriseName,
      };
    }

    if (/^[0-9a-fA-F]{64,66}$/.test(hash)) {
      const res = await this.handleUserJoinCommand(ownWhiteId, hash);
      return {
        success: res.success,
        type: res.success ? 'user' : 'unknown',
        message: res.message,
        enterpriseName: res.enterpriseName,
      };
    }

    return {
      success: false,
      type: 'unknown',
      message: i18nService.t('auth_service.invalid_qr_code'),
    };
  },

  async updateAdminPermissions(
    adminWhiteId: string,
    orgId: string,
    appId: string,
    categories: string[]
  ): Promise<boolean> {
    return await helpDeskStationService.saveAdminAlloc(adminWhiteId, orgId, appId, categories);
  },

  async replaceGlobalAdmin(newAdminWhiteId: string, tenantBlindId: string): Promise<boolean> {
    const targetBlind = WhiteDeskCrypto.generateBlindId(newAdminWhiteId);
    if (!targetBlind) return false;
    const ownId = await CryptoService.ensureDeviceIdentity();

    let certPayload: any = {};
    try {
      const pkRes = await signedApiFetch<{ public_key?: string }>(
        `/api/keys/lookup?blind_id=${encodeURIComponent(targetBlind)}`,
        { method: 'GET' }
      );
      if (pkRes.ok && pkRes.data?.public_key && isValidP256PublicKey(pkRes.data.public_key)) {
        certPayload = signAdminAuthorityCert({
          targetBlindId: targetBlind,
          targetPublicKeyHex: pkRes.data.public_key,
          role: 'global_admin',
          enterpriseBlindId: tenantBlindId,
          signerPrivateKeyHex: ownId.privateKeyHex,
        });
      }
    } catch {}

    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'replace_global_admin',
        target_blind_id: targetBlind,
        enterprise_blind_id: tenantBlindId,
        role: 'global_admin',
        alias: i18nService.t('provisioning.role_global_admin'),
        ...certPayload,
      },
    });
    return res.ok;
  },

  async blockOrDeleteUser(
    userWhiteId: string,
    tenantBlindId: string,
    action: 'block' | 'delete'
  ): Promise<boolean> {
    const blindId = WhiteDeskCrypto.generateBlindId(userWhiteId);
    if (!blindId) return false;
    const res = await signedApiFetch('/api/station/users', {
      method: 'POST',
      body: {
        action,
        user_blind_id: blindId,
        enterprise_blind_id: tenantBlindId,
      },
    });
    // The admins keep their ticket copies; the user's own phone erases its side after asking the server
    return res.ok;
  },

  async promoteUserToAdmin(
    userWhiteId: string,
    tenantBlindId: string,
    role: 'admin' | 'global_admin' = 'admin'
  ): Promise<boolean> {
    const blindId = WhiteDeskCrypto.generateBlindId(userWhiteId);
    if (!blindId) return false;
    const alias =
      role === 'global_admin'
        ? i18nService.t('provisioning.role_global_admin')
        : await generateCosmoAlias('admin');
    const ownId = await CryptoService.ensureDeviceIdentity();

    let certPayload: any = {};
    try {
      const pkRes = await signedApiFetch<{ public_key?: string }>(
        `/api/keys/lookup?blind_id=${encodeURIComponent(blindId)}`,
        { method: 'GET' }
      );
      if (pkRes.ok && pkRes.data?.public_key && isValidP256PublicKey(pkRes.data.public_key)) {
        certPayload = signAdminAuthorityCert({
          targetBlindId: blindId,
          targetPublicKeyHex: pkRes.data.public_key,
          role,
          enterpriseBlindId: tenantBlindId,
          signerPrivateKeyHex: ownId.privateKeyHex,
        });
      }
    } catch {}

    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'promote',
        target_blind_id: blindId,
        enterprise_blind_id: tenantBlindId,
        role,
        alias,
        ...certPayload,
      },
    });
    return res.ok;
  },

  async grantAdminFromTicket(
    ticket: HelpDeskTicket,
    role: string = 'admin',
    alias?: string,
    appId: string = '*',
    _categoryId: string = '*',
    orgId: string = 'default'
  ): Promise<boolean> {
    const ownId = await CryptoService.ensureDeviceIdentity();
    const targetBlindId = WhiteDeskCrypto.generateBlindId(
      ticket.user_blind_id || ticket.user_white_id || ''
    );
    if (!targetBlindId) return false;

    const finalAlias = alias || (await generateCosmoAlias(role));
    const rawOrg = orgId.trim().toLowerCase();
    const cleanOrg = !rawOrg || rawOrg.startsWith('blind_') || rawOrg.length > 32 ? ticket.unit_id || 'default' : rawOrg;
    const cleanApp = appId.trim().toLowerCase() || 'all';
    const entId = ticket.enterprise_blind_id || 'default';

    let certPayload: any = {};
    try {
      const pkRes = await signedApiFetch<{ public_key?: string }>(
        `/api/keys/lookup?blind_id=${encodeURIComponent(targetBlindId)}`,
        { method: 'GET' }
      );
      if (pkRes.ok && pkRes.data?.public_key && isValidP256PublicKey(pkRes.data.public_key)) {
        certPayload = signAdminAuthorityCert({
          targetBlindId,
          targetPublicKeyHex: pkRes.data.public_key,
          role,
          enterpriseBlindId: entId,
          signerPrivateKeyHex: ownId.privateKeyHex,
        });
      }
    } catch {}

    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'promote',
        target_blind_id: targetBlindId,
        enterprise_blind_id: entId,
        unit_id: cleanOrg,
        app_id: cleanApp,
        alias: finalAlias,
        role,
        ...certPayload,
      },
    });
    if (!res.ok) return false;

    const now = Date.now();
    const messageId = `msg_${csprngHex(6)}`;
    const systemMsg: HelpDeskMessage = {
      id: messageId,
      ticket_id: ticket.id,
      app_id: ticket.app_id || 'inwhite',
      sender_white_id: ownId.blindId,
      sender_blind_id: ownId.blindId,
      is_admin: true,
      message: i18nService.t('auth_service.grant_admin_ed25519_sealed', { alias: finalAlias }),
      created_at: now,
    };
    await keystoreTicketVault.appendMessage(ticket.id, systemMsg);

    ticket.status = 'resolved';
    ticket.updated_at = now;
    await keystoreTicketVault.upsertTicket(ticket);

    try {
      await apiClient.sendRelayMessage({
        ticket_id: ticket.id,
        sender_blind_id: ownId.blindId,
        recipient_blind_id: targetBlindId,
        enterprise_blind_id: entId,
        encrypted_payload: JSON.stringify({
          type: 'ticket_reply',
          ticket_id: ticket.id,
          status: 'resolved',
          updated_at: now,
          message: systemMsg,
        }),
      });
    } catch {}

    return true;
  },
};
