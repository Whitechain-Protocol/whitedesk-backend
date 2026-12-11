import { DeviceEventEmitter } from 'react-native';
import { SafeSecureStore } from '../storageService';
import { keystoreConfigVault } from '../keystoreConfigVault';
import { CryptoService } from '../cryptoService';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { i18nService } from '../i18nService';
import { signedApiFetch, invalidateHelpDeskRoleCache } from './db';
import { STORAGE_KEYS, TenantEntry, TenantLicenseData } from './types';
import { mergeAdvancedFeaturesConfig } from './featurePolicyResolver';
import {
  AdvancedFeaturesConfig,
  DEFAULT_ADVANCED_FEATURES_CONFIG,
  UserAdvancedPreferences,
  DEFAULT_USER_ADVANCED_PREFERENCES,
} from '../../components/helpdesk/types';

function parseDateTimestamp(val: any): number | undefined {
  if (!val) return undefined;
  if (typeof val === 'number') return val > 1e11 ? val : val * 1000;
  const strVal = String(val).trim().replace(' ', 'T');
  const parsed = new Date(strVal).getTime();
  if (!isNaN(parsed)) return parsed;
  const num = Number(val);
  if (!isNaN(num) && num > 0) return num > 1e11 ? num : num * 1000;
  return undefined;
}

/** Server-only code prefixes per role (must match Worker `UNIFIED_CODE_SPECS`). */
const EXPECTED_CODE_PREFIX: Record<'global_admin' | 'admin' | 'user', RegExp> = {
  global_admin: /^ga_cosmos_[0-9a-f]{48}$/,
  admin: /^adm_oper_[0-9a-f]{48}$/,
  user: /^usr_div_[0-9a-f]{48}$/,
};

/** Resolves a usable tenant id: empty / 'default' falls back to the signed-in admin's own enterprise. */
async function resolveCodeTenant(enterpriseBlindId?: string | null): Promise<string> {
  const direct = String(enterpriseBlindId || '').trim();
  if (direct && direct !== 'default' && direct !== 'all') return direct;
  const own = String((await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) || '').trim();
  return own && own !== 'default' ? own : '';
}

/** Plan, settings and name come from one endpoint; the screens that open together share one request. */
const ENTERPRISE_CONFIG_REUSE_MS = 5_000;
const enterpriseConfigReads = new Map<string, { at: number; read: Promise<any> }>();

function readEnterpriseConfig(enterpriseBlindId: string): Promise<any> {
  const known = enterpriseConfigReads.get(enterpriseBlindId);
  if (known && Date.now() - known.at < ENTERPRISE_CONFIG_REUSE_MS) return known.read;
  const read = signedApiFetch<any>(
    `/api/enterprises/config?enterprise_blind_id=${encodeURIComponent(enterpriseBlindId)}&stats=0`
  ).then((res) => {
    if (!res.ok) enterpriseConfigReads.delete(enterpriseBlindId);
    return res;
  });
  enterpriseConfigReads.set(enterpriseBlindId, { at: Date.now(), read });
  return read;
}

async function writeEnterprise(path: string, body: Record<string, any>): Promise<any> {
  const res = await signedApiFetch<any>(path, { method: 'POST', body });
  enterpriseConfigReads.clear();
  return res;
}

/** Creates a server-only code and only returns it if the Worker issued a well-formed code of the requested role. */
async function requestServerCode(
  role: 'global_admin' | 'admin' | 'user',
  enterpriseBlindId: string,
  body: Record<string, any>,
  failKey: string
): Promise<{ success: boolean; hash?: string; expiresAt?: number; message?: string }> {
  try {
    const tenant = await resolveCodeTenant(enterpriseBlindId);
    if (!tenant) return { success: false, message: i18nService.t(failKey) };
    const res = await signedApiFetch<any>('/api/codes/create', {
      method: 'POST',
      body: { ...body, type: role, enterprise_blind_id: tenant },
    });
    const code = String(res.data?.hash || res.data?.code || '').trim();
    if (!res.ok || !EXPECTED_CODE_PREFIX[role].test(code)) {
      return { success: false, message: i18nService.t(failKey) };
    }
    return { success: true, hash: code, expiresAt: Number(res.data?.expiresAt || 0) };
  } catch {
    return { success: false, message: i18nService.t(failKey) };
  }
}

export function resolveGracePeriodDays(
  planId: string,
  billingCycle: string,
  dbPlanGrace?: any
): number {
  const cleanPlan = (planId || 'trial').toLowerCase();
  const cleanCycle = (billingCycle || 'monthly').toLowerCase();

  if (dbPlanGrace !== undefined && dbPlanGrace !== null) {
    if (typeof dbPlanGrace === 'string' && dbPlanGrace.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(dbPlanGrace);
        if (cleanPlan === 'trial' && Number(parsed.trial) > 0) return Number(parsed.trial);
        if (cleanCycle === 'annual' && Number(parsed.annual) > 0) return Number(parsed.annual);
        if (Number(parsed.monthly) > 0) return Number(parsed.monthly);
      } catch {}
    } else if (typeof dbPlanGrace === 'object') {
      if (cleanPlan === 'trial' && Number(dbPlanGrace.trial) > 0) return Number(dbPlanGrace.trial);
      if (cleanCycle === 'annual' && Number(dbPlanGrace.annual) > 0) return Number(dbPlanGrace.annual);
      if (Number(dbPlanGrace.monthly) > 0) return Number(dbPlanGrace.monthly);
    }
  }

  if (cleanPlan === 'trial') {
    const n = Number(dbPlanGrace);
    return !isNaN(n) && n > 0 ? n : 3;
  }
  if (cleanCycle === 'annual') {
    const n = Number(dbPlanGrace);
    return !isNaN(n) && n >= 15 ? n : 15;
  }
  const n = Number(dbPlanGrace);
  return !isNaN(n) && n > 0 && n !== 3 && n !== 15 ? n : 5;
}

export function resolveWarningIntervals(
  planId: string,
  billingCycle: string,
  dbPlanWarn?: any
): number {
  const cleanPlan = (planId || 'trial').toLowerCase();
  const cleanCycle = (billingCycle || 'monthly').toLowerCase();

  if (dbPlanWarn !== undefined && dbPlanWarn !== null) {
    if (typeof dbPlanWarn === 'string' && dbPlanWarn.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(dbPlanWarn);
        if (cleanPlan === 'trial' && Number(parsed.trial) > 0) return Number(parsed.trial);
        if (cleanCycle === 'annual' && Number(parsed.annual) > 0) return Number(parsed.annual);
        if (Number(parsed.monthly) > 0) return Number(parsed.monthly);
      } catch {}
    } else if (typeof dbPlanWarn === 'object') {
      if (cleanPlan === 'trial' && Number(dbPlanWarn.trial) > 0) return Number(dbPlanWarn.trial);
      if (cleanCycle === 'annual' && Number(dbPlanWarn.annual) > 0) return Number(dbPlanWarn.annual);
      if (Number(dbPlanWarn.monthly) > 0) return Number(dbPlanWarn.monthly);
    }
  }

  if (cleanPlan === 'trial') {
    const n = Number(dbPlanWarn);
    return !isNaN(n) && n > 0 ? n : 12;
  }
  if (cleanCycle === 'annual') {
    const n = Number(dbPlanWarn);
    return !isNaN(n) && n >= 48 ? n : 48;
  }
  const n = Number(dbPlanWarn);
  return !isNaN(n) && n > 0 && n !== 12 && n !== 48 ? n : 24;
}

export function resolvePlanAttachmentLimits(
  planId: string,
  dbLimitMb?: any,
  dbMaxCount?: any
): { fileTransferLimitMb: number; noAttachmentLimit: number } {
  const cleanPlan = (planId || 'trial').toLowerCase();
  const defaultMb = cleanPlan === 'live' ? 120 : cleanPlan === 'core' ? 60 : 25;
  const defaultCount = cleanPlan === 'live' ? 10 : cleanPlan === 'core' ? 5 : 2;
  const parsedMb = Number(dbLimitMb);
  const parsedCount = Number(dbMaxCount);
  return {
    fileTransferLimitMb: !isNaN(parsedMb) && parsedMb > 0 ? parsedMb : defaultMb,
    noAttachmentLimit: !isNaN(parsedCount) && parsedCount > 0 ? parsedCount : defaultCount,
  };
}

export function computeDynamicLicenseState(lic: TenantLicenseData): TenantLicenseData {
  const now = Date.now();
  const isTrialPlan = lic.planId === 'trial';
  const gracePeriodDays = resolveGracePeriodDays(lic.planId, lic.billingCycle, lic.gracePeriodDays);
  const warningIntervals = resolveWarningIntervals(lic.planId, lic.billingCycle, lic.warningIntervals);

  const baseEndAt = lic.subscriptionEndAt || lic.trialEndAt;
  const graceEndsAt =
    lic.graceEndsAt || (baseEndAt ? baseEndAt + gracePeriodDays * 24 * 60 * 60 * 1000 : undefined);

  let trialDaysRemaining = lic.trialDaysRemaining ?? 7;
  const trialRefEnd = lic.trialEndAt || (isTrialPlan ? lic.subscriptionEndAt : undefined);
  if (trialRefEnd) {
    if (trialRefEnd > now) {
      trialDaysRemaining = Math.max(1, Math.ceil((trialRefEnd - now) / (1000 * 60 * 60 * 24)));
    } else {
      trialDaysRemaining = 0;
    }
  }

  const isInGracePeriod = Boolean(baseEndAt && graceEndsAt && now >= baseEndAt && now < graceEndsAt);
  const isGraceExpired = Boolean(graceEndsAt && now >= graceEndsAt);

  let graceDaysRemaining = gracePeriodDays;
  if (graceEndsAt) {
    if (graceEndsAt > now) {
      const refStart = baseEndAt && now > baseEndAt ? now : baseEndAt || now;
      graceDaysRemaining = Math.max(
        1,
        Math.min(gracePeriodDays, Math.ceil((graceEndsAt - refStart) / (1000 * 60 * 60 * 24)))
      );
    } else {
      graceDaysRemaining = 0;
    }
  }

  let status: 'trialing' | 'active' | 'grace_period' | 'expired' = isTrialPlan ? 'trialing' : 'active';
  if (isGraceExpired) {
    status = 'expired';
  } else if (isInGracePeriod) {
    status = 'grace_period';
  } else if (baseEndAt && now < baseEndAt) {
    status = isTrialPlan ? 'trialing' : 'active';
  }

  return {
    ...lic,
    status,
    gracePeriodDays,
    warningIntervals,
    graceEndsAt,
    graceDaysRemaining,
    trialDaysRemaining,
    isInGracePeriod,
    isGraceExpired,
  };
}

/**
 * WhiteDesk License & Enterprise Service (Signed REST API — Zero Raw SQL):
 * Manages tenant creation, licensing, server-generated access codes, branding,
 * custom fields, catalog, and advanced enterprise configurations.
 */
export const helpDeskLicenseService = {
  async getAllTenants(): Promise<TenantEntry[]> {
    const fetchRemote = async (): Promise<TenantEntry[]> => {
      const res = await signedApiFetch<{ success?: boolean; tenants?: any[] }>('/api/enterprises/list');
      const rows = Array.isArray(res.data?.tenants) ? res.data.tenants : [];
      const mapped: TenantEntry[] = rows.map((r: any) => ({
        enterprise_blind_id: String(r.enterprise_blind_id),
        name: String(r.name),
        org_pub: String(r.org_pub || ''),
        is_founder_enterprise: Boolean(r.is_founder_enterprise),
        created_at: Number(r.created_at || Date.now()),
      }));
      if (mapped.length > 0) {
        await keystoreConfigVault.setAllTenants(mapped);
      }
      return mapped;
    };

    try {
      const cached = await keystoreConfigVault.getAllTenants();
      if (cached && cached.length > 0) {
        void fetchRemote().catch(() => {});
        return cached;
      }
      return await fetchRemote();
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getAllTenants error:', e);
      return [];
    }
  },

  /**
   * Self-Service Multi-Tenant Provisioning via Server-Authoritative `/api/enterprises/create`.
   * The server creates the enterprise, registers the caller as Global Admin of THAT enterprise only,
   * and generates CSPRNG 48-hex Genesis Bundle keys (`adm_rec_` + 10x `usr_acc_`) stored hashed in D1.
   */
  async createSelfServiceTenant(
    tenantName: string,
    customFields?: Array<{ key: string; label: string; required?: boolean }>,
    catalog?: Array<Record<string, string>>
  ): Promise<{
    success: boolean;
    enterpriseBlindId?: string;
    tenantName?: string;
    globalAdminHash?: string;
    adminHash?: string;
    userHash?: string;
    adminRecoveryKey?: string;
    userAccessKeys?: string[];
    message?: string;
  }> {
    const cleanName = (tenantName || '').trim();
    if (!cleanName) {
      return { success: false, message: i18nService.t('license_service.provide_valid_company_name') };
    }

    try {
      const identity = await CryptoService.ensureDeviceIdentity();
      const alias = (await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS)) || 'Global Admin';
      const res = await signedApiFetch<any>('/api/enterprises/create', {
        method: 'POST',
        body: {
          name: cleanName,
          alias,
          custom_fields: customFields || [],
          catalog: catalog || [],
        },
      });

      if (!res.ok || !res.data?.success || !res.data?.enterprise_blind_id) {
        return {
          success: false,
          message: i18nService.t('license_service.tenant_create_error', {
            error: String(res.error || 'Server rejected enterprise creation'),
          }),
        };
      }

      const enterpriseBlindId = String(res.data.enterprise_blind_id);
      const adminRecoveryKey = String(res.data.admin_recovery_key || '');
      const userAccessKeys: string[] = Array.isArray(res.data.user_access_keys)
        ? res.data.user_access_keys.map(String)
        : [];

      const now = Date.now();
      const trialExpiresAt = now + 7 * 24 * 60 * 60 * 1000;
      const trialGraceDays = 3;
      const trialWarningIntervals = 12;
      const trialGraceEndsAt = trialExpiresAt + trialGraceDays * 24 * 60 * 60 * 1000;

      await keystoreConfigVault.setTenantLicense(enterpriseBlindId, {
        enterpriseBlindId,
        planId: 'trial',
        planName: i18nService.t('license_service.plan_trial_14_days'),
        tierLevel: 0,
        status: 'trialing',
        monthlyPrice: 0,
        annualMonthlyPrice: 0,
        billingCycle: 'monthly',
        features: [
          i18nService.t('license_service.feature_trial_14_days'),
          i18nService.t('license_service.feature_1_admin_recovery'),
          i18nService.t('license_service.feature_10_blind_access'),
          i18nService.t('license_service.feature_sovereign_whitechain'),
        ],
        trialDaysRemaining: 7,
        trialStartAt: now,
        trialEndAt: trialExpiresAt,
        subscriptionStartAt: now,
        subscriptionEndAt: trialExpiresAt,
        gracePeriodDays: trialGraceDays,
        warningIntervals: trialWarningIntervals,
        graceEndsAt: trialGraceEndsAt,
        graceDaysRemaining: trialGraceDays,
        isInGracePeriod: false,
        isGraceExpired: false,
        hasRemoteDesktop: true,
        hasAuditLogs: true,
      });

      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, 'global_admin');
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID, enterpriseBlindId);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME, cleanName);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID, enterpriseBlindId);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_WHITE_ID, identity.blindId);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID, enterpriseBlindId);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME, cleanName);
      invalidateHelpDeskRoleCache();

      try {
        await SafeSecureStore.setItemAsync(`custom_fields_${enterpriseBlindId}`, JSON.stringify(customFields || []));
        await SafeSecureStore.setItemAsync(`catalog_${enterpriseBlindId}`, JSON.stringify(catalog || []));
      } catch {}

      return {
        success: true,
        enterpriseBlindId,
        tenantName: cleanName,
        adminHash: adminRecoveryKey,
        userHash: userAccessKeys[0] || '',
        adminRecoveryKey,
        userAccessKeys,
        message: i18nService.t('license_service.tenant_created_success', { tenantName: cleanName }),
      };
    } catch (e: any) {
      console.warn('[HelpDeskLicenseService] createSelfServiceTenant error:', e);
      return {
        success: false,
        message: i18nService.t('license_service.tenant_create_error', { error: String(e?.message || e) }),
      };
    }
  },

  async getActiveEnterpriseBlindId(): Promise<string | null> {
    const adminEnt = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID);
    if (adminEnt) return adminEnt;
    const userEnt = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID);
    if (userEnt) return userEnt;
    return null;
  },

  async getTenantCustomFieldsAndCatalog(enterpriseBlindId?: string): Promise<{
    customFields: Array<{ key: string; label: string; required?: boolean }>;
    catalog: Array<Record<string, string>>;
  }> {
    const tenantId = enterpriseBlindId || (await this.getActiveEnterpriseBlindId()) || 'default';
    try {
      const cachedFields = await SafeSecureStore.getItemAsync(`custom_fields_${tenantId}`);
      const cachedCatalog = await SafeSecureStore.getItemAsync(`catalog_${tenantId}`);
      if (cachedFields && cachedCatalog) {
        return {
          customFields: JSON.parse(cachedFields),
          catalog: JSON.parse(cachedCatalog),
        };
      }

      const res = await readEnterpriseConfig(tenantId);
      const ent = res.data?.enterprise;
      if (res.ok && ent) {
        const customFields =
          typeof ent.custom_fields === 'string' ? JSON.parse(ent.custom_fields || '[]') : ent.custom_fields || [];
        const catalog = typeof ent.catalog === 'string' ? JSON.parse(ent.catalog || '[]') : ent.catalog || [];
        await SafeSecureStore.setItemAsync(`custom_fields_${tenantId}`, JSON.stringify(customFields));
        await SafeSecureStore.setItemAsync(`catalog_${tenantId}`, JSON.stringify(catalog));
        return { customFields, catalog };
      }
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getTenantCustomFieldsAndCatalog error:', e);
    }
    return { customFields: [], catalog: [] };
  },

  async updateTenantCustomFieldsAndCatalog(
    enterpriseBlindId: string,
    customFields: Array<{ key: string; label: string; required?: boolean }>,
    catalog?: Array<Record<string, string>>
  ): Promise<boolean> {
    try {
      const res = await writeEnterprise('/api/enterprises/config', {
        enterprise_blind_id: enterpriseBlindId,
        custom_fields: customFields || [],
        catalog: catalog || [],
      });
      if (!res.ok) return false;
      await SafeSecureStore.setItemAsync(`custom_fields_${enterpriseBlindId}`, JSON.stringify(customFields || []));
      await SafeSecureStore.setItemAsync(`catalog_${enterpriseBlindId}`, JSON.stringify(catalog || []));
      return true;
    } catch (e) {
      console.warn('[HelpDeskLicenseService] updateTenantCustomFieldsAndCatalog error:', e);
      return false;
    }
  },

  async getEnterpriseDescription(enterpriseBlindId?: string | null): Promise<string> {
    try {
      const rawId = (enterpriseBlindId || (await this.getActiveEnterpriseBlindId()) || 'default').trim();
      const cleanId = await this.resolveEnterpriseBlindIdForLicense(rawId);
      const meta = await keystoreConfigVault.getTenantMeta(cleanId);
      if (typeof meta?.description === 'string' && meta.description.length > 0) {
        return meta.description;
      }
      const cached =
        (await SafeSecureStore.getItemAsync(`enterprise_desc_${cleanId}`)) ||
        (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ENTERPRISE_DESCRIPTION));
      return cached || '';
    } catch {
      return '';
    }
  },

  async updateEnterpriseName(
    enterpriseBlindId: string,
    newName: string,
    newDescription?: string
  ): Promise<boolean> {
    try {
      const cleanName = (newName || '').trim();
      if (!cleanName) return false;
      const cleanTenantId = await this.resolveEnterpriseBlindIdForLicense(enterpriseBlindId);
      const payload: Record<string, any> = {
        enterprise_blind_id: cleanTenantId && cleanTenantId !== 'default' ? cleanTenantId : enterpriseBlindId,
        name: cleanName,
      };
      const hasDesc = newDescription !== undefined;
      const cleanDesc = hasDesc ? String(newDescription || '').trim().slice(0, 200) : undefined;
      if (hasDesc) {
        payload.description = cleanDesc;
      }
      const res = await writeEnterprise('/api/enterprises/config', payload);
      if (!res.ok) return false;
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME, cleanName);
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.USER_ENTERPRISE_NAME, cleanName);
      if (hasDesc) {
        await SafeSecureStore.setItemAsync(STORAGE_KEYS.ENTERPRISE_DESCRIPTION, cleanDesc || '');
        await SafeSecureStore.setItemAsync(`enterprise_desc_${payload.enterprise_blind_id}`, cleanDesc || '');
      }
      await keystoreConfigVault.setTenantMeta(payload.enterprise_blind_id, {
        name: cleanName,
        ...(hasDesc ? { description: cleanDesc || '' } : {}),
      });
      DeviceEventEmitter.emit('onEnterpriseProfileUpdated', {
        enterpriseBlindId: payload.enterprise_blind_id,
        name: cleanName,
        ...(hasDesc ? { description: cleanDesc || '' } : {}),
      });
      return true;
    } catch (e) {
      console.warn('[HelpDeskLicenseService] updateEnterpriseName error:', e);
      return false;
    }
  },

  async getAdvancedFeaturesConfig(
    enterpriseBlindId?: string,
    forceRemote: boolean = true
  ): Promise<AdvancedFeaturesConfig> {
    const rawTenantId = enterpriseBlindId || (await this.getActiveEnterpriseBlindId()) || 'default';
    const cleanTenantId = await this.resolveEnterpriseBlindIdForLicense(rawTenantId);
    const cacheKey = `advanced_config_${cleanTenantId}`;

    try {
      if (!forceRemote) {
        const cached =
          (await SafeSecureStore.getItemAsync(cacheKey)) ||
          (await SafeSecureStore.getItemAsync(`advanced_config_${rawTenantId}`));
        if (cached) {
          return mergeAdvancedFeaturesConfig(JSON.parse(cached));
        }
      }

      if (cleanTenantId && cleanTenantId !== 'default') {
        const res = await readEnterpriseConfig(cleanTenantId);
        const entObj = res.data?.enterprise;
        if (res.ok && entObj && typeof entObj.description === 'string') {
          const syncedDesc = entObj.description.trim();
          await SafeSecureStore.setItemAsync(`enterprise_desc_${cleanTenantId}`, syncedDesc);
          await SafeSecureStore.setItemAsync(STORAGE_KEYS.ENTERPRISE_DESCRIPTION, syncedDesc);
          await keystoreConfigVault.setTenantMeta(cleanTenantId, {
            ...(entObj.name ? { name: String(entObj.name) } : {}),
            description: syncedDesc,
          });
          DeviceEventEmitter.emit('onEnterpriseProfileUpdated', {
            enterpriseBlindId: cleanTenantId,
            name: entObj.name ? String(entObj.name) : undefined,
            description: syncedDesc,
          });
        }
        const rawCfg = entObj?.advanced_features_config;
        if (res.ok && rawCfg) {
          const remoteConfig = typeof rawCfg === 'string' ? JSON.parse(rawCfg) : rawCfg;
          if (remoteConfig && typeof remoteConfig === 'object' && Object.keys(remoteConfig).length > 0) {
            const merged = mergeAdvancedFeaturesConfig(remoteConfig);
            const serialized = JSON.stringify(merged);
            await SafeSecureStore.setItemAsync(cacheKey, serialized);
            if (rawTenantId && rawTenantId !== cleanTenantId) {
              await SafeSecureStore.setItemAsync(`advanced_config_${rawTenantId}`, serialized);
            }
            return merged;
          }
        }
      }

      const fallbackCached =
        (await SafeSecureStore.getItemAsync(cacheKey)) ||
        (await SafeSecureStore.getItemAsync(`advanced_config_${rawTenantId}`)) ||
        (await SafeSecureStore.getItemAsync('advanced_config_default'));
      if (fallbackCached) {
        return mergeAdvancedFeaturesConfig(JSON.parse(fallbackCached));
      }
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getAdvancedFeaturesConfig error:', e);
      try {
        const offlineCached =
          (await SafeSecureStore.getItemAsync(cacheKey)) ||
          (await SafeSecureStore.getItemAsync(`advanced_config_${rawTenantId}`));
        if (offlineCached) {
          return mergeAdvancedFeaturesConfig(JSON.parse(offlineCached));
        }
      } catch {}
    }
    return mergeAdvancedFeaturesConfig(DEFAULT_ADVANCED_FEATURES_CONFIG);
  },

  async updateAdvancedFeaturesConfig(enterpriseBlindId: string, config: AdvancedFeaturesConfig): Promise<boolean> {
    return (await this.saveAdvancedFeaturesConfig(enterpriseBlindId, config)) === 'saved';
  },

  /** `forbidden`: the server accepts these settings only from the Global Admin of the enterprise. */
  async saveAdvancedFeaturesConfig(
    enterpriseBlindId: string,
    config: AdvancedFeaturesConfig
  ): Promise<'saved' | 'forbidden' | 'failed'> {
    try {
      const cleanTenantId = await this.resolveEnterpriseBlindIdForLicense(enterpriseBlindId);
      const normalized = mergeAdvancedFeaturesConfig(config);
      const configJson = JSON.stringify(normalized);

      if (cleanTenantId && cleanTenantId !== 'default') {
        const res = await writeEnterprise('/api/enterprises/config', {
          enterprise_blind_id: cleanTenantId,
          advanced_features_config: normalized,
        });
        if (!res.ok) return res.status === 403 ? 'forbidden' : 'failed';
      }

      await SafeSecureStore.setItemAsync(`advanced_config_${cleanTenantId}`, configJson);
      if (enterpriseBlindId && enterpriseBlindId !== cleanTenantId) {
        await SafeSecureStore.setItemAsync(`advanced_config_${enterpriseBlindId}`, configJson);
      }
      await SafeSecureStore.setItemAsync('advanced_config_default', configJson);
      DeviceEventEmitter.emit('onAdvancedConfigUpdated', {
        enterpriseBlindId: cleanTenantId,
        config: normalized,
      });
      return 'saved';
    } catch (e) {
      console.warn('[HelpDeskLicenseService] saveAdvancedFeaturesConfig error:', e);
      return 'failed';
    }
  },

  async getUserAdvancedPreferences(
    whiteId?: string,
    _forceRemote: boolean = false
  ): Promise<UserAdvancedPreferences> {
    try {
      const ownStored = await SafeSecureStore.getItemAsync(STORAGE_KEYS.OWN_WHITE_ID);
      const rawId = (whiteId || ownStored || 'default').trim();
      const targetBlindId = rawId !== 'default' ? WhiteDeskCrypto.generateBlindId(rawId) : 'default';

      const localRaw =
        (await SafeSecureStore.getItemAsync(`user_advanced_prefs_${targetBlindId}`)) ||
        (await SafeSecureStore.getItemAsync(`user_advanced_prefs_${rawId}`));
      if (localRaw) {
        return { ...DEFAULT_USER_ADVANCED_PREFERENCES, ...JSON.parse(localRaw) };
      }
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getUserAdvancedPreferences error:', e);
    }
    return { ...DEFAULT_USER_ADVANCED_PREFERENCES };
  },

  async updateUserAdvancedPreferences(
    whiteId: string,
    prefs: UserAdvancedPreferences
  ): Promise<boolean> {
    try {
      const targetId = whiteId && whiteId !== 'default' ? WhiteDeskCrypto.generateBlindId(whiteId) : 'default';
      const normalized: UserAdvancedPreferences = {
        ...DEFAULT_USER_ADVANCED_PREFERENCES,
        ...prefs,
      };
      const prefsJson = JSON.stringify(normalized);
      await SafeSecureStore.setItemAsync(`user_advanced_prefs_${targetId}`, prefsJson);
      DeviceEventEmitter.emit('onUserPrefsUpdated', {
        blindId: targetId,
        prefs: normalized,
      });
      return true;
    } catch (e) {
      console.warn('[HelpDeskLicenseService] updateUserAdvancedPreferences error:', e);
      return false;
    }
  },

  async getTenantLogo(enterpriseBlindId?: string): Promise<string | null> {
    try {
      const ent =
        enterpriseBlindId && enterpriseBlindId !== 'default'
          ? enterpriseBlindId
          : (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) ||
            (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID)) ||
            'default';

      const logo = await SafeSecureStore.getItemAsync(`tenant_logo_${ent}`);
      if (logo) return logo;
      return await SafeSecureStore.getItemAsync('tenant_logo_default');
    } catch {
      return null;
    }
  },

  async setTenantLogo(enterpriseBlindId: string | undefined, logoUriOrBase64: string | null): Promise<void> {
    try {
      const ent =
        enterpriseBlindId && enterpriseBlindId !== 'default'
          ? enterpriseBlindId
          : (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) ||
            (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID)) ||
            'default';

      if (logoUriOrBase64) {
        await SafeSecureStore.setItemAsync(`tenant_logo_${ent}`, logoUriOrBase64);
        await SafeSecureStore.setItemAsync('tenant_logo_default', logoUriOrBase64);
      } else {
        await SafeSecureStore.deleteItemAsync(`tenant_logo_${ent}`);
        await SafeSecureStore.deleteItemAsync('tenant_logo_default');
      }
    } catch (e) {
      console.warn('[HelpDeskLicenseService] setTenantLogo error:', e);
    }
  },

  async getTenantLogoAlign(enterpriseBlindId?: string): Promise<'left' | 'center' | 'right'> {
    try {
      const ent =
        enterpriseBlindId && enterpriseBlindId !== 'default'
          ? enterpriseBlindId
          : (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) ||
            (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID)) ||
            'default';

      const align =
        (await SafeSecureStore.getItemAsync(`tenant_logo_align_${ent}`)) ||
        (await SafeSecureStore.getItemAsync('tenant_logo_align_default'));
      if (align === 'center' || align === 'right' || align === 'left') {
        return align;
      }
      return 'left';
    } catch {
      return 'left';
    }
  },

  async setTenantLogoAlign(
    enterpriseBlindId: string | undefined,
    align: 'left' | 'center' | 'right'
  ): Promise<void> {
    try {
      const ent =
        enterpriseBlindId && enterpriseBlindId !== 'default'
          ? enterpriseBlindId
          : (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) ||
            (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID)) ||
            'default';

      await SafeSecureStore.setItemAsync(`tenant_logo_align_${ent}`, align);
      await SafeSecureStore.setItemAsync('tenant_logo_align_default', align);
    } catch (e) {
      console.warn('[HelpDeskLicenseService] setTenantLogoAlign error:', e);
    }
  },

  async getTenantLoginSettings(
    enterpriseBlindId?: string | null
  ): Promise<{ allowNameEntry: boolean; transferBlocked: boolean; loginIssueEnabled: boolean }> {
    try {
      const ent =
        enterpriseBlindId && enterpriseBlindId !== 'default'
          ? enterpriseBlindId
          : (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) ||
            (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID)) ||
            'default';
      // Set by the Global Admin for the whole enterprise, so it comes with the other enterprise settings
      const { allowNameEntry } = await this.getAdvancedFeaturesConfig(ent, false);
      const rawIssue = await SafeSecureStore.getItemAsync(`tenant_login_issue_${ent}`);
      return {
        allowNameEntry: allowNameEntry === true,
        transferBlocked: allowNameEntry === false,
        loginIssueEnabled: rawIssue === null ? false : rawIssue === 'true',
      };
    } catch {
      return { allowNameEntry: false, transferBlocked: false, loginIssueEnabled: false };
    }
  },

  async setTenantLoginSettings(
    enterpriseBlindId: string | null | undefined,
    loginIssueEnabled: boolean
  ): Promise<void> {
    try {
      const ent =
        enterpriseBlindId && enterpriseBlindId !== 'default'
          ? enterpriseBlindId
          : (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID)) ||
            (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID)) ||
            'default';
      await SafeSecureStore.setItemAsync(`tenant_login_issue_${ent}`, String(loginIssueEnabled));
    } catch (e) {
      console.warn('[HelpDeskLicenseService] setTenantLoginSettings error:', e);
    }
  },

  /**
   * Generates a unified server-only Admin Operator Code (`adm_oper_` + 48 hex, 12-day TTL, single-use).
   */
  async generateNewAdminHash(
    enterpriseBlindId: string,
    _maxUses: number = 1,
    orgId: string = 'default',
    appId: string = 'whitedesk',
    invitedAlias?: string,
    categories: string[] = ['all']
  ): Promise<{ success: boolean; hash?: string; expiresAt?: number; message?: string }> {
    return requestServerCode(
      'admin',
      enterpriseBlindId,
      {
        unit_id: orgId || 'default',
        app_id: appId || 'whitedesk',
        categories: Array.isArray(categories) && categories.length > 0 ? categories : ['all'],
        invited_alias: invitedAlias && invitedAlias.trim() ? invitedAlias.trim() : undefined,
        max_uses: 1,
      },
      'license_service.hash_generation_failed'
    );
  },

  /**
   * Generates a unified server-only User Onboarding Code (`usr_div_` + 48 hex, 7-day TTL).
   */
  async generateNewUserHash(
    enterpriseBlindId: string,
    maxUses: number = 25,
    orgId: string = 'default',
    appId: string = 'whitedesk'
  ): Promise<{ success: boolean; hash?: string; expiresAt?: number; message?: string }> {
    return requestServerCode(
      'user',
      enterpriseBlindId,
      {
        unit_id: orgId || 'default',
        app_id: appId || 'whitedesk',
        max_uses: Math.max(1, Math.min(10000, Math.floor(Number(maxUses || 25)))),
      },
      'license_service.hash_generation_failed'
    );
  },

  /**
   * Generates a unified server-only Global Admin Code (`ga_cosmos_` + 48 hex, 24h TTL, single-use; Founder only).
   */
  async generateNewGlobalAdminHash(
    enterpriseBlindId: string
  ): Promise<{ success: boolean; hash?: string; expiresAt?: number; message?: string }> {
    return requestServerCode(
      'global_admin',
      enterpriseBlindId,
      { unit_id: 'default', app_id: 'all', max_uses: 1 },
      'license_service.global_admin_hash_failed'
    );
  },

  /** Null when the numbers could not be read, so a screen never shows a wrong 0. */
  async getTenantStats(enterpriseBlindId: string): Promise<{ adminCount: number; userCount: number } | null> {
    try {
      const res = await signedApiFetch<any>(
        `/api/enterprises/config?enterprise_blind_id=${encodeURIComponent(enterpriseBlindId)}`
      );
      if (res.ok && res.data?.stats) {
        return {
          adminCount: Number(res.data.stats.admin_count || 0),
          userCount: Number(res.data.stats.user_count || 0),
        };
      }
      return null;
    } catch {
      return null;
    }
  },

  /**
   * Genesis bundle hashes are now created atomically on the server inside `/api/enterprises/create`.
   * Retained as a safe no-op for caller compatibility.
   */
  async registerGenesisBundleHashes(_params: {
    enterpriseBlindId: string;
    tenantName: string;
    adminRecoveryKey: string;
    userAccessKeys: string[];
  }): Promise<void> {
    return;
  },

  /**
   * Single unified code claim path (O5): delegates directly to server-authoritative `POST /api/codes/claim`
   * via `helpDeskAuthService.claimCodeViaServer`. Never derives identity from the access key.
   */
  async claimUnifiedHash(
    _ownWhiteId: string,
    rawHashInput: string
  ): Promise<{
    success: boolean;
    role: 'founder' | 'global_admin' | 'admin' | 'user';
    enterpriseName: string;
    enterpriseBlindId: string;
    message: string;
  }> {
    const { helpDeskAuthService } = require('./helpDeskAuthService');
    return helpDeskAuthService.claimCodeViaServer(rawHashInput);
  },

  async resolveEnterpriseBlindIdForLicense(enterpriseBlindId?: string): Promise<string> {
    let cleanId = (enterpriseBlindId || '').trim();
    if (!cleanId || cleanId === 'all' || cleanId === 'default') {
      try {
        const [activeId, adminEntId, userEntId] = await Promise.all([
          SafeSecureStore.getItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID),
          SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID),
          SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID),
        ]);
        const candidate = [activeId, adminEntId, userEntId].find(
          (v) => v && v.trim() && v.trim() !== 'all' && v.trim() !== 'default'
        );
        if (candidate) {
          cleanId = candidate.trim();
        }
      } catch {}
    }
    if (!cleanId || cleanId === 'all') {
      cleanId = 'default';
    }
    if (cleanId === 'blind_thewhite_root' || cleanId === 'thewhite') {
      cleanId = 'blind_11fcac28453c3eaa3a06a5db6caf4ca1';
    }
    return cleanId;
  },

  async fetchAndCacheTenantLicenseFromD1(enterpriseBlindId: string): Promise<TenantLicenseData | null> {
    const rawId = (enterpriseBlindId || 'default').trim();
    const cleanId = await this.resolveEnterpriseBlindIdForLicense(rawId);
    try {
      const res = await readEnterpriseConfig(cleanId);
      const r = res.data?.enterprise;
      if (res.ok && r) {
        let features: string[] = [];
        try {
          const parsedFeat = typeof r.features === 'string' ? JSON.parse(r.features) : r.features || [];
          features = Array.isArray(parsedFeat) ? parsedFeat : [];
        } catch {
          features = [];
        }

        const planId = String(r.resolved_plan_id || 'trial').toLowerCase() as 'trial' | 'core' | 'live';
        const billingCycle = String(r.resolved_billing_cycle || 'monthly').toLowerCase() as 'monthly' | 'annual';
        const gracePeriodDays = resolveGracePeriodDays(planId, billingCycle, r.grace_period);
        const warningIntervals = resolveWarningIntervals(planId, billingCycle, r.grace_period_warning_interval);

        const subscriptionStartAt = parseDateTimestamp(r.subscription_start_at);
        const subscriptionEndAt = parseDateTimestamp(r.subscription_end_at);
        const trialStartAt = planId === 'trial' ? subscriptionStartAt : undefined;
        const trialEndAt = planId === 'trial' ? subscriptionEndAt : undefined;
        const graceEndsAt = subscriptionEndAt ? subscriptionEndAt + gracePeriodDays * 24 * 60 * 60 * 1000 : undefined;

        const attachmentLimits = resolvePlanAttachmentLimits(planId, r.file_transfer_limit, r.no_attachment_limit);

        const computed = computeDynamicLicenseState({
          enterpriseBlindId: String(r.enterprise_blind_id || cleanId),
          planId,
          planName: String(
            r.plan_name ||
              (planId === 'live'
                ? i18nService.t('license_service.plan_live_package')
                : planId === 'core'
                ? i18nService.t('license_service.plan_core_package')
                : i18nService.t('license_service.plan_trial_14_days'))
          ),
          tierLevel: Number(r.tier_level ?? (planId === 'live' ? 2 : planId === 'core' ? 1 : 0)),
          status: planId === 'trial' ? 'trialing' : 'active',
          monthlyPrice: Number(r.monthly_price || (planId === 'live' ? 129 : planId === 'core' ? 49 : 0)),
          annualMonthlyPrice: Number(r.annual_price ?? (planId === 'live' ? 99 : planId === 'core' ? 39 : 0)),
          billingCycle,
          features,
          trialStartAt,
          trialEndAt,
          subscriptionStartAt,
          subscriptionEndAt,
          gracePeriodDays,
          warningIntervals,
          graceEndsAt,
          hasRemoteDesktop: planId !== 'core',
          hasAuditLogs: planId !== 'core',
          fileTransferLimitMb: attachmentLimits.fileTransferLimitMb,
          noAttachmentLimit: attachmentLimits.noAttachmentLimit,
        });

        if (typeof r.description === 'string') {
          const syncedDesc = r.description.trim();
          await SafeSecureStore.setItemAsync(`enterprise_desc_${cleanId}`, syncedDesc);
          await SafeSecureStore.setItemAsync(STORAGE_KEYS.ENTERPRISE_DESCRIPTION, syncedDesc);
          await keystoreConfigVault.setTenantMeta(cleanId, {
            ...(r.name ? { name: String(r.name) } : {}),
            description: syncedDesc,
          });
          DeviceEventEmitter.emit('onEnterpriseProfileUpdated', {
            enterpriseBlindId: cleanId,
            name: r.name ? String(r.name) : undefined,
            description: syncedDesc,
          });
        }

        await keystoreConfigVault.setTenantLicense(cleanId, computed);
        if (rawId && rawId !== cleanId) {
          await keystoreConfigVault.setTenantLicense(rawId, computed);
        }
        return computed;
      }
    } catch (e) {
      console.warn('[HelpDeskLicenseService] fetchAndCacheTenantLicenseFromD1 error:', e);
    }
    return null;
  },

  async getTenantActiveLicense(enterpriseBlindId: string, forceRemote: boolean = false): Promise<TenantLicenseData> {
    const rawId = (enterpriseBlindId || 'default').trim();
    const cleanId = await this.resolveEnterpriseBlindIdForLicense(rawId);
    try {
      if (!forceRemote) {
        const cached =
          (await keystoreConfigVault.getTenantLicense(cleanId)) || (await keystoreConfigVault.getTenantLicense(rawId));
        if (cached) {
          void this.fetchAndCacheTenantLicenseFromD1(cleanId);
          return computeDynamicLicenseState(cached);
        }
      }

      const remote = await this.fetchAndCacheTenantLicenseFromD1(cleanId);
      if (remote) return remote;

      const offlineCached =
        (await keystoreConfigVault.getTenantLicense(cleanId)) || (await keystoreConfigVault.getTenantLicense(rawId));
      if (offlineCached) return computeDynamicLicenseState(offlineCached);
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getTenantActiveLicense error:', e);
    }

    return computeDynamicLicenseState({
      enterpriseBlindId: cleanId,
      planId: 'trial',
      planName: i18nService.t('license_service.plan_trial_14_days'),
      tierLevel: 0,
      status: 'trialing',
      monthlyPrice: 0,
      annualMonthlyPrice: 0,
      billingCycle: 'monthly',
      features: [
        i18nService.t('license_service.feature_trial_14_days'),
        i18nService.t('license_service.feature_1_admin_recovery'),
        i18nService.t('license_service.feature_10_blind_access'),
        i18nService.t('license_service.feature_sovereign_whitechain'),
      ],
      trialDaysRemaining: 7,
      gracePeriodDays: 3,
      warningIntervals: 12,
      hasRemoteDesktop: true,
      hasAuditLogs: true,
    });
  },

  async acknowledgeGraceWarning(): Promise<void> {
    try {
      await SafeSecureStore.setItemAsync(STORAGE_KEYS.LAST_GRACE_WARN_TS, String(Date.now()));
    } catch (e) {
      console.warn('[HelpDeskLicenseService] acknowledgeGraceWarning error:', e);
    }
  },

  async shouldShowGracePeriodWarning(license: TenantLicenseData): Promise<boolean> {
    if (!license.isInGracePeriod) return false;
    try {
      const lastWarnRaw = await SafeSecureStore.getItemAsync(STORAGE_KEYS.LAST_GRACE_WARN_TS);
      if (!lastWarnRaw) return true;
      const lastWarnTs = Number(lastWarnRaw);
      if (isNaN(lastWarnTs) || lastWarnTs <= 0) return true;

      const intervalHours = resolveWarningIntervals(license.planId, license.billingCycle, license.warningIntervals);
      const intervalMs = intervalHours * 60 * 60 * 1000;
      return Date.now() - lastWarnTs >= intervalMs;
    } catch {
      return true;
    }
  },

  async getUpgradePlans(currentTierLevel: number): Promise<
    Array<{
      id: 'core' | 'live';
      name: string;
      tierLevel: number;
      monthlyPrice: number;
      annualMonthlyPrice: number;
      gracePeriodDays: number;
      annualGracePeriodDays: number;
      warningIntervals: number;
      annualWarningIntervals: number;
      features: string[];
      hasRemoteDesktop: boolean;
      hasAuditLogs: boolean;
    }>
  > {
    try {
      const all = await this.getAllPlans();
      return all.filter((p) => p.tierLevel > Number(currentTierLevel));
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getUpgradePlans error:', e);
      return [];
    }
  },

  async getAllPlans(): Promise<
    Array<{
      id: 'core' | 'live';
      name: string;
      tierLevel: number;
      monthlyPrice: number;
      annualMonthlyPrice: number;
      gracePeriodDays: number;
      annualGracePeriodDays: number;
      warningIntervals: number;
      annualWarningIntervals: number;
      features: string[];
      hasRemoteDesktop: boolean;
      hasAuditLogs: boolean;
    }>
  > {
    const defaultPlans = [
      {
        id: 'core' as const,
        name: i18nService.t('license_service.plan_core_package'),
        tierLevel: 1,
        monthlyPrice: 49,
        annualMonthlyPrice: 39,
        gracePeriodDays: 5,
        annualGracePeriodDays: 15,
        warningIntervals: 24,
        annualWarningIntervals: 48,
        features: [],
        hasRemoteDesktop: false,
        hasAuditLogs: false,
      },
      {
        id: 'live' as const,
        name: i18nService.t('license_service.plan_live_package'),
        tierLevel: 2,
        monthlyPrice: 129,
        annualMonthlyPrice: 99,
        gracePeriodDays: 5,
        annualGracePeriodDays: 15,
        warningIntervals: 24,
        annualWarningIntervals: 48,
        features: [],
        hasRemoteDesktop: true,
        hasAuditLogs: true,
      },
    ];

    try {
      const cachedPlans = await keystoreConfigVault.getLicensePlans();
      const fetchRemotePlans = async () => {
        const res = await signedApiFetch<{ success?: boolean; plans?: any[] }>('/api/license/plans');
        const rows = (res.data?.plans || []).filter((r: any) => Number(r.tier_level) > 0);
        const mapped = rows.map((r: any) => {
          let features: string[] = [];
          try {
            const parsed = typeof r.features === 'string' ? JSON.parse(r.features) : r.features || [];
            features = Array.isArray(parsed) ? parsed : [];
          } catch {
            features = [];
          }
          const planId = String(r.id);
          return {
            id: planId as any,
            name: String(r.name),
            tierLevel: Number(r.tier_level),
            monthlyPrice: Number(r.monthly_price),
            annualMonthlyPrice: Number(r.annual_price ?? r.annual_monthly_price),
            gracePeriodDays: resolveGracePeriodDays(planId, 'monthly', r.grace_period),
            annualGracePeriodDays: resolveGracePeriodDays(planId, 'annual', r.grace_period),
            warningIntervals: resolveWarningIntervals(planId, 'monthly', r.grace_period_warning_interval),
            annualWarningIntervals: resolveWarningIntervals(planId, 'annual', r.grace_period_warning_interval),
            features,
            hasRemoteDesktop: planId === 'live',
            hasAuditLogs: planId === 'live',
          };
        });
        if (mapped.length > 0) {
          await keystoreConfigVault.setLicensePlans(mapped);
          return mapped;
        }
        return defaultPlans;
      };

      if (cachedPlans && cachedPlans.length > 0) {
        void fetchRemotePlans();
        return cachedPlans;
      }

      return await fetchRemotePlans();
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getAllPlans error:', e);
      return defaultPlans;
    }
  },

  async upgradeTenantLicense(
    enterpriseBlindId: string,
    targetPlanId: 'core' | 'live',
    billingCycle: 'monthly' | 'annual' = 'monthly',
    _licenseHash?: string
  ): Promise<{ success: boolean; license?: TenantLicenseData; message?: string }> {
    const rawId = (enterpriseBlindId || 'default').trim();
    const cleanId = await this.resolveEnterpriseBlindIdForLicense(rawId);
    try {
      const res = await writeEnterprise('/api/enterprises/license', {
        enterprise_blind_id: cleanId,
        plan_id: targetPlanId,
        billing_cycle: billingCycle,
      });
      if (!res.ok) {
        return {
          success: false,
          message: i18nService.t('license_service.license_upgrade_error', {
            error: String(res.error || 'Forbidden'),
          }),
        };
      }

      const now = Date.now();
      const durationDays = billingCycle === 'annual' ? 365 : 30;
      const graceDays = billingCycle === 'annual' ? 15 : 5;
      const warnIntervals = billingCycle === 'annual' ? 48 : 24;
      const subEnd = now + durationDays * 24 * 60 * 60 * 1000;
      const graceEnd = subEnd + graceDays * 24 * 60 * 60 * 1000;
      const isLive = targetPlanId === 'live';

      const optimisticLicense = computeDynamicLicenseState({
        enterpriseBlindId: cleanId,
        planId: targetPlanId,
        planName: isLive
          ? i18nService.t('license_service.plan_live_package')
          : i18nService.t('license_service.plan_core_package'),
        tierLevel: isLive ? 2 : 1,
        status: 'active',
        monthlyPrice: isLive ? 129 : 49,
        annualMonthlyPrice: isLive ? 99 : 39,
        billingCycle,
        features: [],
        subscriptionStartAt: now,
        subscriptionEndAt: subEnd,
        gracePeriodDays: graceDays,
        warningIntervals: warnIntervals,
        graceEndsAt: graceEnd,
        hasRemoteDesktop: isLive,
        hasAuditLogs: isLive,
        ...resolvePlanAttachmentLimits(targetPlanId),
      });

      await keystoreConfigVault.setTenantLicense(cleanId, optimisticLicense);
      if (rawId && rawId !== cleanId) {
        await keystoreConfigVault.setTenantLicense(rawId, optimisticLicense);
      }
      try {
        await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.LAST_GRACE_WARN_TS);
      } catch {}

      if (isLive) {
        try {
          const existingCfg = await this.getAdvancedFeaturesConfig(cleanId, true);
          const unlockedLiveCfg: AdvancedFeaturesConfig = {
            ...existingCfg,
            voiceCall: {
              ...existingCfg.voiceCall,
              enabled: true,
              policy: 'mutual_consent',
              allowUserInitiate: true,
              allowUserToggle: true,
            },
            pushToTalk: {
              ...existingCfg.pushToTalk,
              enabled: true,
              radioEnabled: true,
              allowUserPtt: true,
              allowUserPttToggle: true,
              allowGroupBroadcast: true,
              allowUserRadioToggle: true,
            },
            remoteDesktop: {
              ...(existingCfg.remoteDesktop || {}),
              enabled: true,
              allowFullScreen: true,
              allowUserToggle: true,
            },
          };
          await this.updateAdvancedFeaturesConfig(cleanId, unlockedLiveCfg);
        } catch {}
      }

      const remoteUpdated = await this.fetchAndCacheTenantLicenseFromD1(cleanId);
      const finalLicense = remoteUpdated && remoteUpdated.planId === targetPlanId ? remoteUpdated : optimisticLicense;
      DeviceEventEmitter.emit('onTenantLicenseUpdated', finalLicense);

      return {
        success: true,
        license: finalLicense,
        message: i18nService.t('license_service.license_activated_success', { planName: finalLicense.planName }),
      };
    } catch (err: any) {
      console.warn('[HelpDeskLicenseService] upgradeTenantLicense error:', err);
      return {
        success: false,
        message: i18nService.t('license_service.license_upgrade_error', { error: String(err?.message || err) }),
      };
    }
  },

  async activateLicenseWithHash(
    enterpriseBlindId: string,
    hash: string
  ): Promise<{ success: boolean; license?: any; message?: string }> {
    const cleanHash = (hash || '').trim().toUpperCase();
    if (!cleanHash) {
      return { success: false, message: i18nService.t('license_service.provide_valid_license_hash') };
    }
    const targetPlan: 'core' | 'live' =
      cleanHash.includes('LIVE') || cleanHash.includes('PRO') || cleanHash.startsWith('LIVE-') ? 'live' : 'core';
    return await this.upgradeTenantLicense(enterpriseBlindId, targetPlan, 'annual', cleanHash);
  },

  async getLicensePlans(): Promise<
    Array<{
      id: string;
      name: string;
      tier_level: number;
      monthly_price: number;
      annual_price: number;
      features: string[];
      grace_period: string;
      grace_period_warning_interval: string;
      is_active: boolean;
    }>
  > {
    try {
      const res = await signedApiFetch<{ success?: boolean; plans?: any[] }>('/api/license/plans');
      const rows = res.data?.plans || [];
      return rows.map((r: any) => {
        let features: string[] = [];
        try {
          const parsed = typeof r.features === 'string' ? JSON.parse(r.features) : r.features || [];
          features = Array.isArray(parsed) ? parsed : [];
        } catch {
          features = [];
        }
        return {
          id: String(r.id),
          name: String(r.name),
          tier_level: Number(r.tier_level ?? 0),
          monthly_price: Number(r.monthly_price ?? 0),
          annual_price: Number(r.annual_price ?? 0),
          features,
          grace_period: String(r.grace_period ?? '3'),
          grace_period_warning_interval: String(r.grace_period_warning_interval ?? '12'),
          is_active: Boolean(r.is_active),
        };
      });
    } catch (e) {
      console.warn('[HelpDeskLicenseService] getLicensePlans error:', e);
      return [];
    }
  },

  async getLicenseAddons(): Promise<
    Array<{
      id: string;
      title: string;
      price: string;
      type: string;
      amount: number;
      sort_order: number;
    }>
  > {
    return [];
  },
};
