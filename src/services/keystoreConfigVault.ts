import type {
  HelpDeskCategory,
  OrgEntry,
  AppCatEntry,
  TenantEntry,
  TenantLicenseData,
} from './helpDeskService';
import {
  AdvancedFeaturesConfig,
  DEFAULT_ADVANCED_FEATURES_CONFIG,
} from '../components/helpdesk/types';
import { configVaultDb } from './vaultEngine/configDb';
import { ensureLegacyVaultsMigrated } from './vaultEngine/vaultMigration';

export interface TenantMetaVault {
  name?: string;
  description?: string;
  enterpriseBlindId?: string;
  logoUri?: string | null;
  logoAlign?: 'left' | 'center' | 'right';
  customFields?: Array<{ key: string; label: string; required?: boolean }>;
  catalog?: Array<Record<string, string>>;
  advancedConfig?: AdvancedFeaturesConfig;
  license?: TenantLicenseData;
  updatedAt?: number;
}

export interface SystemVaultConfig {
  tenantsMeta: Record<string, TenantMetaVault>;
  categories: Record<string, HelpDeskCategory[]>;
  orgs: Record<string, OrgEntry[]>;
  apps: Record<string, AppCatEntry[]>;
  allTenants: TenantEntry[];
  licensePlans?: any[];
  lastSyncedAt?: number;
}

const DEFAULT_CONFIG: SystemVaultConfig = {
  tenantsMeta: {},
  categories: {},
  orgs: {},
  apps: {},
  allTenants: [],
  licensePlans: [],
  lastSyncedAt: 0,
};

class KeystoreConfigVault {
  private inMemoryCache: SystemVaultConfig | null = null;
  private readyPromise: Promise<void> | null = null;

  private async ensureReady(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      await ensureLegacyVaultsMigrated();
      await configVaultDb.ensureOpen();
    })();
    return this.readyPromise;
  }

  /**
   * Instant Local Read from isolated WAL SQLite config vault (`vaults/config/config.db`).
   */
  async getConfig(): Promise<SystemVaultConfig> {
    if (this.inMemoryCache) {
      return this.inMemoryCache;
    }

    try {
      await this.ensureReady();
      const loaded = await configVaultDb.loadFullSnapshot();
      this.inMemoryCache = { ...DEFAULT_CONFIG, ...loaded };
      return this.inMemoryCache;
    } catch (err) {
      console.warn('[KeystoreConfigVault] Error reading SQLite config vault:', err);
    }

    const fallback: SystemVaultConfig = { ...DEFAULT_CONFIG };
    this.inMemoryCache = fallback;
    return fallback;
  }

  /**
   * Persists full configuration snapshot into isolated SQLite tables (`vaults/config/config.db`).
   */
  async saveConfig(config: SystemVaultConfig): Promise<void> {
    this.inMemoryCache = config;
    try {
      await this.ensureReady();
      await configVaultDb.saveFullSnapshot(config);
    } catch (err) {
      console.warn('[KeystoreConfigVault] Error saving SQLite config vault:', err);
    }
  }

  // --- TENANT META ---
  async getTenantMeta(tenantId: string = 'default'): Promise<TenantMetaVault> {
    if (this.inMemoryCache?.tenantsMeta[tenantId]) {
      return this.inMemoryCache.tenantsMeta[tenantId];
    }
    try {
      await this.ensureReady();
      const meta = await configVaultDb.getTenantMeta(tenantId);
      if (this.inMemoryCache) {
        this.inMemoryCache.tenantsMeta[tenantId] = meta;
      }
      return meta;
    } catch {
      return {
        enterpriseBlindId: tenantId,
        logoAlign: 'left',
        advancedConfig: DEFAULT_ADVANCED_FEATURES_CONFIG,
      };
    }
  }

  async setTenantMeta(tenantId: string = 'default', meta: Partial<TenantMetaVault>): Promise<void> {
    await this.ensureReady();
    const merged = await configVaultDb.setTenantMeta(tenantId, meta);
    if (this.inMemoryCache) {
      this.inMemoryCache.tenantsMeta[tenantId] = merged;
    }
  }

  // --- CATEGORIES ---
  async getCategories(tenantId: string = 'all'): Promise<HelpDeskCategory[]> {
    if (this.inMemoryCache?.categories[tenantId]) {
      return this.inMemoryCache.categories[tenantId];
    }
    await this.ensureReady();
    const list = await configVaultDb.getCategories(tenantId);
    if (this.inMemoryCache) {
      this.inMemoryCache.categories[tenantId] = list;
    }
    return list;
  }

  async setCategories(tenantId: string = 'all', categories: HelpDeskCategory[]): Promise<void> {
    await this.ensureReady();
    await configVaultDb.setCategories(tenantId, categories);
    if (this.inMemoryCache) {
      this.inMemoryCache.categories[tenantId] = categories;
    }
  }

  // --- ORGS ---
  async getOrgs(tenantId: string = 'all'): Promise<OrgEntry[]> {
    if (this.inMemoryCache?.orgs[tenantId]) {
      return this.inMemoryCache.orgs[tenantId];
    }
    await this.ensureReady();
    const list = await configVaultDb.getOrgs(tenantId);
    if (this.inMemoryCache) {
      this.inMemoryCache.orgs[tenantId] = list;
    }
    return list;
  }

  async setOrgs(tenantId: string = 'all', orgs: OrgEntry[]): Promise<void> {
    await this.ensureReady();
    await configVaultDb.setOrgs(tenantId, orgs);
    if (this.inMemoryCache) {
      this.inMemoryCache.orgs[tenantId] = orgs;
    }
  }

  // --- APPS ---
  async getApps(tenantId: string = 'all'): Promise<AppCatEntry[]> {
    if (this.inMemoryCache?.apps[tenantId]) {
      return this.inMemoryCache.apps[tenantId];
    }
    await this.ensureReady();
    const list = await configVaultDb.getApps(tenantId);
    if (this.inMemoryCache) {
      this.inMemoryCache.apps[tenantId] = list;
    }
    return list;
  }

  async setApps(tenantId: string = 'all', apps: AppCatEntry[]): Promise<void> {
    await this.ensureReady();
    await configVaultDb.setApps(tenantId, apps);
    if (this.inMemoryCache) {
      this.inMemoryCache.apps[tenantId] = apps;
    }
  }

  // --- ALL TENANTS ---
  async getAllTenants(): Promise<TenantEntry[]> {
    if (this.inMemoryCache?.allTenants && this.inMemoryCache.allTenants.length > 0) {
      return this.inMemoryCache.allTenants;
    }
    await this.ensureReady();
    const list = await configVaultDb.getAllTenants();
    if (this.inMemoryCache) {
      this.inMemoryCache.allTenants = list;
    }
    return list;
  }

  async setAllTenants(tenants: TenantEntry[]): Promise<void> {
    await this.ensureReady();
    await configVaultDb.setAllTenants(tenants);
    if (this.inMemoryCache) {
      this.inMemoryCache.allTenants = tenants;
    }
  }

  // --- TENANT LICENSE (0ms Instant Read + Row-level SQLite Persistence) ---
  async getTenantLicense(tenantId: string = 'default'): Promise<TenantLicenseData | null> {
    const cached = this.inMemoryCache?.tenantsMeta[tenantId]?.license;
    if (cached) return cached;
    await this.ensureReady();
    const loaded = await configVaultDb.getTenantLicense(tenantId);
    if (loaded && this.inMemoryCache) {
      const existing = this.inMemoryCache.tenantsMeta[tenantId] || { enterpriseBlindId: tenantId };
      this.inMemoryCache.tenantsMeta[tenantId] = {
        ...existing,
        license: loaded,
      };
    }
    return loaded;
  }

  async setTenantLicense(tenantId: string = 'default', license: TenantLicenseData): Promise<void> {
    await this.ensureReady();
    await configVaultDb.setTenantLicense(tenantId, license);
    if (this.inMemoryCache) {
      const existing = this.inMemoryCache.tenantsMeta[tenantId] || { enterpriseBlindId: tenantId };
      this.inMemoryCache.tenantsMeta[tenantId] = {
        ...existing,
        license: { ...license, updatedAt: Date.now() },
        updatedAt: Date.now(),
      };
    }
  }

  /**
   * 0ms synchronous lookup of tenant attachment limits from warm RAM / config.db cache.
   * Defaults safely to Trial tier (25 MB / 2 attachments) when uncached or expired.
   */
  getTenantAttachmentLimitsSync(tenantId: string = 'default'): {
    fileTransferLimitMb: number;
    noAttachmentLimit: number;
    maxBytes: number;
    planId: string;
  } {
    const cleanId = (tenantId || 'default').trim();
    const lic = this.inMemoryCache?.tenantsMeta[cleanId]?.license;
    if (!lic || lic.status === 'expired' || lic.isGraceExpired) {
      return {
        fileTransferLimitMb: 25,
        noAttachmentLimit: 2,
        maxBytes: 25 * 1024 * 1024,
        planId: lic?.planId || 'trial',
      };
    }
    const plan = (lic.planId || 'trial').toLowerCase();
    const defaultMb = plan === 'live' ? 120 : plan === 'core' ? 60 : 25;
    const defaultCount = plan === 'live' ? 10 : plan === 'core' ? 5 : 2;
    const limitMb =
      typeof lic.fileTransferLimitMb === 'number' && lic.fileTransferLimitMb > 0
        ? lic.fileTransferLimitMb
        : defaultMb;
    const maxCount =
      typeof lic.noAttachmentLimit === 'number' && lic.noAttachmentLimit > 0
        ? lic.noAttachmentLimit
        : defaultCount;
    return {
      fileTransferLimitMb: limitMb,
      noAttachmentLimit: maxCount,
      maxBytes: limitMb * 1024 * 1024,
      planId: plan,
    };
  }

  // --- LICENSE PLANS ---
  async getLicensePlans(): Promise<any[]> {
    if (this.inMemoryCache?.licensePlans && this.inMemoryCache.licensePlans.length > 0) {
      return this.inMemoryCache.licensePlans;
    }
    await this.ensureReady();
    const plans = await configVaultDb.getLicensePlans();
    if (this.inMemoryCache) {
      this.inMemoryCache.licensePlans = plans;
    }
    return plans;
  }

  async setLicensePlans(plans: any[]): Promise<void> {
    await this.ensureReady();
    await configVaultDb.setLicensePlans(plans);
    if (this.inMemoryCache) {
      this.inMemoryCache.licensePlans = plans;
    }
  }
}

export const keystoreConfigVault = new KeystoreConfigVault();
