import * as SQLite from 'expo-sqlite';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { vaultKeyManager } from './vaultKeys';
import type {
  HelpDeskCategory,
  OrgEntry,
  AppCatEntry,
  TenantEntry,
  TenantLicenseData,
} from '../helpDeskService';
import type { TenantMetaVault, SystemVaultConfig } from '../keystoreConfigVault';
import { DEFAULT_ADVANCED_FEATURES_CONFIG } from '../../components/helpdesk/types';
import { normalizeLegacyUnitFields } from '../helpdesk/legacyUnitNaming';

function getConfigVaultDir(): string {
  return `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/vaults/config`;
}

class ConfigVaultDb {
  private db: SQLite.SQLiteDatabase | null = null;
  private openPromise: Promise<SQLite.SQLiteDatabase> | null = null;

  async ensureOpen(): Promise<SQLite.SQLiteDatabase> {
    if (this.db) return this.db;
    if (this.openPromise) return this.openPromise;

    this.openPromise = (async () => {
      await vaultKeyManager.ensureInitialized();
      const dir = getConfigVaultDir();
      if (!(await ReactNativeBlobUtil.fs.isDir(dir))) {
        await ReactNativeBlobUtil.fs.mkdir(dir);
      }
      const database = SQLite.openDatabaseSync('config.db', undefined, dir);
      database.execSync('PRAGMA journal_mode = WAL;');
      database.execSync('PRAGMA synchronous = NORMAL;');
      database.execSync('PRAGMA temp_store = MEMORY;');

      const verRow = database.getFirstSync<{ user_version: number }>('PRAGMA user_version;');
      const currentVersion = Number(verRow?.user_version || 0);

      // Naming integrity (v4): local tables/columns use `enterprise` (never `tenant`). Idempotent, runs before CREATE.
      const hasTable = (name: string) =>
        !!database.getFirstSync<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [name]);
      try {
        if (hasTable('tenants') && !hasTable('enterprises')) {
          database.execSync('ALTER TABLE tenants RENAME TO enterprises;');
        }
        if (hasTable('enterprises')) {
          const cols = database.getAllSync<{ name: string }>('PRAGMA table_info(enterprises);').map(c => c.name);
          if (cols.includes('is_founder_tenant') && !cols.includes('is_founder_enterprise')) {
            database.execSync('ALTER TABLE enterprises RENAME COLUMN is_founder_tenant TO is_founder_enterprise;');
          }
        }
        database.execSync(`
          DROP INDEX IF EXISTS idx_orgs_tenant;
          DROP INDEX IF EXISTS idx_apps_tenant;
          DROP INDEX IF EXISTS idx_categories_tenant;
        `);
        if (hasTable('policies_and_licenses')) {
          database.execSync(`
            UPDATE OR REPLACE policies_and_licenses SET scope_key = 'all_enterprises' WHERE scope_key = 'all_tenants';
            UPDATE OR REPLACE policies_and_licenses SET scope_key = 'enterprise_meta::' || substr(scope_key, 14) WHERE scope_key LIKE 'tenant_meta::%';
          `);
        }
      } catch (e) {
        console.warn('[configDb] enterprise naming migration failed:', e);
      }

      // Naming integrity (v5): a sub-division of an enterprise is a `unit` (never `org`). Idempotent, runs before CREATE.
      try {
        if (hasTable('orgs') && !hasTable('units')) {
          database.execSync('ALTER TABLE orgs RENAME TO units;');
        }
        for (const table of ['units', 'apps', 'categories']) {
          if (!hasTable(table)) continue;
          const cols = database.getAllSync<{ name: string }>(`PRAGMA table_info(${table});`).map(c => c.name);
          if (cols.includes('org_id') && !cols.includes('unit_id')) {
            database.execSync(`ALTER TABLE ${table} RENAME COLUMN org_id TO unit_id;`);
          }
        }
        database.execSync('DROP INDEX IF EXISTS idx_orgs_enterprise;');
        if (hasTable('policies_and_licenses')) {
          database.execSync(
            `UPDATE OR REPLACE policies_and_licenses SET scope_key = 'units::' || substr(scope_key, 7) WHERE scope_key LIKE 'orgs::%';`
          );
        }
      } catch (e) {
        console.warn('[configDb] unit naming migration failed:', e);
      }

      database.execSync(`
        CREATE TABLE IF NOT EXISTS enterprises (
          enterprise_blind_id TEXT PRIMARY KEY NOT NULL,
          name TEXT,
          description TEXT DEFAULT '',
          org_pub TEXT,
          is_founder_enterprise INTEGER DEFAULT 0,
          logo_path TEXT,
          logo_align TEXT DEFAULT 'left',
          allow_name_entry INTEGER DEFAULT 0,
          created_at INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS units (
          unit_id TEXT PRIMARY KEY NOT NULL,
          enterprise_blind_id TEXT NOT NULL,
          name TEXT NOT NULL,
          created_at INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_units_enterprise ON units(enterprise_blind_id);

        CREATE TABLE IF NOT EXISTS apps (
          app_id TEXT PRIMARY KEY NOT NULL,
          enterprise_blind_id TEXT NOT NULL,
          unit_id TEXT,
          name TEXT NOT NULL,
          updated_at INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_apps_enterprise ON apps(enterprise_blind_id, unit_id);

        CREATE TABLE IF NOT EXISTS categories (
          id TEXT PRIMARY KEY NOT NULL,
          key TEXT NOT NULL,
          enterprise_blind_id TEXT NOT NULL,
          unit_id TEXT,
          app_id TEXT,
          icon TEXT,
          label_tr TEXT,
          label_en TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_categories_enterprise ON categories(enterprise_blind_id, unit_id, app_id);

        CREATE TABLE IF NOT EXISTS policies_and_licenses (
          scope_key TEXT PRIMARY KEY NOT NULL,
          config_enc TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);

      if (currentVersion < 3) {
        try {
          database.execSync(`ALTER TABLE enterprises ADD COLUMN description TEXT DEFAULT '';`);
        } catch {}
        database.execSync('PRAGMA user_version = 3;');
      }

      this.db = database;
      return database;
    })();

    try {
      return await this.openPromise;
    } finally {
      this.openPromise = null;
    }
  }

  private writePolicyRow(db: SQLite.SQLiteDatabase, scopeKey: string, value: unknown): void {
    const enc = vaultKeyManager.encryptTextSync(JSON.stringify(value), 'whitedesk-config');
    db.runSync(
      `INSERT OR REPLACE INTO policies_and_licenses (scope_key, config_enc, updated_at) VALUES (?, ?, ?)`,
      [scopeKey, enc, Date.now()]
    );
  }

  private readPolicyRow<T>(db: SQLite.SQLiteDatabase, scopeKey: string): T | null {
    const row = db.getFirstSync<{ config_enc: string }>(
      `SELECT config_enc FROM policies_and_licenses WHERE scope_key = ?`,
      [scopeKey]
    );
    if (!row?.config_enc) return null;
    try {
      const plain = vaultKeyManager.decryptTextSync(row.config_enc, 'whitedesk-config');
      if (!plain) return null;
      return normalizeLegacyUnitFields(JSON.parse(plain)) as T;
    } catch {
      return null;
    }
  }

  async getPolicyRaw<T>(scopeKey: string): Promise<T | null> {
    const db = await this.ensureOpen();
    return this.readPolicyRow<T>(db, scopeKey);
  }

  async setPolicyRaw(scopeKey: string, value: unknown): Promise<void> {
    const db = await this.ensureOpen();
    this.writePolicyRow(db, scopeKey, value);
  }

  async getTenantMeta(tenantId: string = 'default'): Promise<TenantMetaVault> {
    const db = await this.ensureOpen();
    const stored = this.readPolicyRow<TenantMetaVault>(db, `enterprise_meta::${tenantId}`);
    if (stored) {
      return {
        enterpriseBlindId: tenantId,
        logoAlign: 'left',
        advancedConfig: DEFAULT_ADVANCED_FEATURES_CONFIG,
        ...stored,
      };
    }
    const row = db.getFirstSync<{
      enterprise_blind_id: string;
      name: string | null;
      description: string | null;
      logo_path: string | null;
      logo_align: string | null;
    }>(
      `SELECT enterprise_blind_id, name, description, logo_path, logo_align FROM enterprises WHERE enterprise_blind_id = ?`,
      [tenantId]
    );
    if (row) {
      return {
        enterpriseBlindId: row.enterprise_blind_id,
        name: row.name || undefined,
        description: row.description || '',
        logoUri: row.logo_path || null,
        logoAlign: (row.logo_align as 'left' | 'center' | 'right') || 'left',
        advancedConfig: DEFAULT_ADVANCED_FEATURES_CONFIG,
      };
    }
    return {
      enterpriseBlindId: tenantId,
      logoAlign: 'left',
      advancedConfig: DEFAULT_ADVANCED_FEATURES_CONFIG,
    };
  }

  async setTenantMeta(tenantId: string = 'default', meta: Partial<TenantMetaVault>): Promise<TenantMetaVault> {
    const db = await this.ensureOpen();
    const existing = await this.getTenantMeta(tenantId);
    const merged: TenantMetaVault = {
      ...existing,
      ...meta,
      enterpriseBlindId: meta.enterpriseBlindId || existing.enterpriseBlindId || tenantId,
      updatedAt: Date.now(),
    };
    db.withTransactionSync(() => {
      this.writePolicyRow(db, `enterprise_meta::${tenantId}`, merged);
      const existingTenant = db.getFirstSync<{ org_pub: string | null; is_founder_enterprise: number | null; created_at: number | null }>(
        `SELECT org_pub, is_founder_enterprise, created_at FROM enterprises WHERE enterprise_blind_id = ?`,
        [tenantId]
      );
      db.runSync(
        `INSERT OR REPLACE INTO enterprises (
          enterprise_blind_id, name, description, org_pub, is_founder_enterprise, logo_path, logo_align, allow_name_entry, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          tenantId,
          merged.name ?? null,
          merged.description ?? '',
          existingTenant?.org_pub ?? null,
          existingTenant?.is_founder_enterprise ?? 0,
          merged.logoUri ?? null,
          merged.logoAlign ?? 'left',
          (merged.advancedConfig as any)?.allowNameEntry ? 1 : 0,
          existingTenant?.created_at ?? Date.now(),
        ]
      );
    });
    return merged;
  }

  async getAllTenants(): Promise<TenantEntry[]> {
    const db = await this.ensureOpen();
    const stored = this.readPolicyRow<TenantEntry[]>(db, 'all_enterprises');
    if (Array.isArray(stored)) return stored;

    const rows = db.getAllSync<{
      enterprise_blind_id: string;
      name: string | null;
      description: string | null;
      org_pub: string | null;
      is_founder_enterprise: number | null;
      logo_path: string | null;
      logo_align: string | null;
      allow_name_entry: number | null;
      created_at: number | null;
    }>(`SELECT * FROM enterprises ORDER BY created_at DESC`);
    return rows.map((r) => ({
      enterprise_blind_id: r.enterprise_blind_id,
      name: r.name || '',
      description: r.description || '',
      org_pub: r.org_pub || undefined,
      is_founder_enterprise: Boolean(r.is_founder_enterprise),
      logo_path: r.logo_path || undefined,
      logo_align: (r.logo_align as 'left' | 'center' | 'right') || 'left',
      allow_name_entry: Boolean(r.allow_name_entry),
      created_at: r.created_at || undefined,
    })) as unknown as TenantEntry[];
  }

  async setAllTenants(tenants: TenantEntry[]): Promise<void> {
    const db = await this.ensureOpen();
    const list = Array.isArray(tenants) ? tenants : [];
    db.withTransactionSync(() => {
      this.writePolicyRow(db, 'all_enterprises', list);
      for (const t of list) {
        const blindId = (t as any).enterprise_blind_id || (t as any).enterpriseBlindId || (t as any).id;
        if (!blindId) continue;
        db.runSync(
          `INSERT OR REPLACE INTO enterprises (
            enterprise_blind_id, name, description, org_pub, is_founder_enterprise, logo_path, logo_align, allow_name_entry, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(blindId),
            (t as any).name ?? null,
            (t as any).description ?? '',
            (t as any).org_pub ?? (t as any).orgPub ?? null,
            (t as any).is_founder_enterprise || (t as any).is_founder_tenant || (t as any).isFounderTenant ? 1 : 0,
            (t as any).logo_path ?? (t as any).logoUri ?? null,
            (t as any).logo_align ?? (t as any).logoAlign ?? 'left',
            (t as any).allow_name_entry || (t as any).allowNameEntry ? 1 : 0,
            Number((t as any).created_at || Date.now()),
          ]
        );
      }
    });
  }

  async getOrgs(tenantId: string = 'all'): Promise<OrgEntry[]> {
    const db = await this.ensureOpen();
    const direct = this.readPolicyRow<OrgEntry[]>(db, `units::${tenantId}`);
    if (Array.isArray(direct)) return direct;
    if (tenantId !== 'all') {
      const fallback = this.readPolicyRow<OrgEntry[]>(db, 'units::all');
      if (Array.isArray(fallback)) return fallback;
    }
    const rows =
      tenantId === 'all'
        ? db.getAllSync<{ unit_id: string; enterprise_blind_id: string; name: string; created_at: number }>(
            `SELECT unit_id, enterprise_blind_id, name, created_at FROM units ORDER BY name ASC`
          )
        : db.getAllSync<{ unit_id: string; enterprise_blind_id: string; name: string; created_at: number }>(
            `SELECT unit_id, enterprise_blind_id, name, created_at FROM units WHERE enterprise_blind_id = ? ORDER BY name ASC`,
            [tenantId]
          );
    return rows.map((r) => ({
      unit_id: r.unit_id.includes('::') ? r.unit_id.split('::').slice(1).join('::') : r.unit_id,
      enterprise_blind_id: r.enterprise_blind_id,
      name: r.name,
      created_at: r.created_at,
    })) as unknown as OrgEntry[];
  }

  async setOrgs(tenantId: string = 'all', orgs: OrgEntry[]): Promise<void> {
    const db = await this.ensureOpen();
    const list = Array.isArray(orgs) ? orgs : [];
    db.withTransactionSync(() => {
      this.writePolicyRow(db, `units::${tenantId}`, list);
      if (tenantId !== 'all') {
        db.runSync(`DELETE FROM units WHERE enterprise_blind_id = ?`, [tenantId]);
      }
      for (const o of list) {
        const rawOrgId = (o as any).unit_id || (o as any).org_id || (o as any).id;
        if (!rawOrgId) continue;
        const ownerTenant = (o as any).enterprise_blind_id || tenantId;
        const pk = `${ownerTenant}::${rawOrgId}`;
        db.runSync(
          `INSERT OR REPLACE INTO units (unit_id, enterprise_blind_id, name, created_at) VALUES (?, ?, ?, ?)`,
          [pk, String(ownerTenant), String((o as any).name || rawOrgId), Number((o as any).created_at || Date.now())]
        );
      }
    });
  }

  async getApps(tenantId: string = 'all'): Promise<AppCatEntry[]> {
    const db = await this.ensureOpen();
    const direct = this.readPolicyRow<AppCatEntry[]>(db, `apps::${tenantId}`);
    if (Array.isArray(direct)) return direct;
    if (tenantId !== 'all') {
      const fallback = this.readPolicyRow<AppCatEntry[]>(db, 'apps::all');
      if (Array.isArray(fallback)) return fallback;
    }
    const rows =
      tenantId === 'all'
        ? db.getAllSync<{ app_id: string; enterprise_blind_id: string; unit_id: string | null; name: string; updated_at: number }>(
            `SELECT app_id, enterprise_blind_id, unit_id, name, updated_at FROM apps ORDER BY name ASC`
          )
        : db.getAllSync<{ app_id: string; enterprise_blind_id: string; unit_id: string | null; name: string; updated_at: number }>(
            `SELECT app_id, enterprise_blind_id, unit_id, name, updated_at FROM apps WHERE enterprise_blind_id = ? ORDER BY name ASC`,
            [tenantId]
          );
    return rows.map((r) => ({
      app_id: r.app_id.includes('::') ? r.app_id.split('::').slice(1).join('::') : r.app_id,
      enterprise_blind_id: r.enterprise_blind_id,
      unit_id: r.unit_id || undefined,
      name: r.name,
      updated_at: r.updated_at,
    })) as unknown as AppCatEntry[];
  }

  async setApps(tenantId: string = 'all', apps: AppCatEntry[]): Promise<void> {
    const db = await this.ensureOpen();
    const list = Array.isArray(apps) ? apps : [];
    db.withTransactionSync(() => {
      this.writePolicyRow(db, `apps::${tenantId}`, list);
      if (tenantId !== 'all') {
        db.runSync(`DELETE FROM apps WHERE enterprise_blind_id = ?`, [tenantId]);
      }
      for (const a of list) {
        const rawAppId = (a as any).app_id || (a as any).id;
        if (!rawAppId) continue;
        const ownerTenant = (a as any).enterprise_blind_id || tenantId;
        const pk = `${ownerTenant}::${rawAppId}`;
        db.runSync(
          `INSERT OR REPLACE INTO apps (app_id, enterprise_blind_id, unit_id, name, updated_at) VALUES (?, ?, ?, ?, ?)`,
          [
            pk,
            String(ownerTenant),
            (a as any).unit_id ?? null,
            String((a as any).name || rawAppId),
            Number((a as any).updated_at || Date.now()),
          ]
        );
      }
    });
  }

  async getCategories(tenantId: string = 'all'): Promise<HelpDeskCategory[]> {
    const db = await this.ensureOpen();
    const direct = this.readPolicyRow<HelpDeskCategory[]>(db, `categories::${tenantId}`);
    if (Array.isArray(direct)) return direct;
    if (tenantId !== 'all') {
      const fallback = this.readPolicyRow<HelpDeskCategory[]>(db, 'categories::all');
      if (Array.isArray(fallback)) return fallback;
    }
    const rows =
      tenantId === 'all'
        ? db.getAllSync<{
            id: string;
            key: string;
            enterprise_blind_id: string;
            unit_id: string | null;
            app_id: string | null;
            icon: string | null;
            label_tr: string | null;
            label_en: string | null;
          }>(`SELECT * FROM categories`)
        : db.getAllSync<{
            id: string;
            key: string;
            enterprise_blind_id: string;
            unit_id: string | null;
            app_id: string | null;
            icon: string | null;
            label_tr: string | null;
            label_en: string | null;
          }>(`SELECT * FROM categories WHERE enterprise_blind_id = ?`, [tenantId]);
    return rows.map((r) => ({
      id: r.id.startsWith(`${r.enterprise_blind_id}::`) ? r.id.slice(r.enterprise_blind_id.length + 2) : r.id,
      key: r.key,
      enterprise_blind_id: r.enterprise_blind_id,
      unit_id: r.unit_id || undefined,
      app_id: r.app_id || undefined,
      icon: r.icon || undefined,
      label_tr: r.label_tr || r.key,
      label_en: r.label_en || r.key,
    })) as unknown as HelpDeskCategory[];
  }

  async setCategories(tenantId: string = 'all', categories: HelpDeskCategory[]): Promise<void> {
    const db = await this.ensureOpen();
    const list = Array.isArray(categories) ? categories : [];
    db.withTransactionSync(() => {
      this.writePolicyRow(db, `categories::${tenantId}`, list);
      if (tenantId !== 'all') {
        db.runSync(`DELETE FROM categories WHERE enterprise_blind_id = ?`, [tenantId]);
      }
      for (let i = 0; i < list.length; i++) {
        const c = list[i] as any;
        const key = String(c.key || c.id || `cat_${i}`);
        const ownerTenant = String(c.enterprise_blind_id || tenantId);
        const pk = `${ownerTenant}::${c.id || `${c.unit_id || ''}::${c.app_id || ''}::${key}`}`;
        db.runSync(
          `INSERT OR REPLACE INTO categories (
            id, key, enterprise_blind_id, unit_id, app_id, icon, label_tr, label_en
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            pk,
            key,
            ownerTenant,
            c.unit_id ?? null,
            c.app_id ?? null,
            c.icon ?? null,
            c.label_tr ?? c.labels?.tr ?? key,
            c.label_en ?? c.labels?.en ?? key,
          ]
        );
      }
    });
  }

  async getTenantLicense(tenantId: string = 'default'): Promise<TenantLicenseData | null> {
    const meta = await this.getTenantMeta(tenantId);
    if (meta?.license) return meta.license;
    return null;
  }

  async setTenantLicense(tenantId: string = 'default', license: TenantLicenseData): Promise<void> {
    await this.setTenantMeta(tenantId, {
      license: {
        ...license,
        updatedAt: Date.now(),
      },
    });
  }

  async getLicensePlans(): Promise<any[]> {
    const db = await this.ensureOpen();
    return this.readPolicyRow<any[]>(db, 'license_plans') || [];
  }

  async setLicensePlans(plans: any[]): Promise<void> {
    const db = await this.ensureOpen();
    this.writePolicyRow(db, 'license_plans', Array.isArray(plans) ? plans : []);
  }

  async loadFullSnapshot(): Promise<SystemVaultConfig> {
    const db = await this.ensureOpen();
    const rows = db.getAllSync<{ scope_key: string; config_enc: string }>(
      `SELECT scope_key, config_enc FROM policies_and_licenses`
    );
    const snapshot: SystemVaultConfig = {
      tenantsMeta: {},
      categories: {},
      orgs: {},
      apps: {},
      allTenants: [],
      licensePlans: [],
      lastSyncedAt: 0,
    };

    for (const row of rows) {
      let parsed: any = null;
      try {
        const plain = vaultKeyManager.decryptTextSync(row.config_enc, 'whitedesk-config');
        if (plain) parsed = JSON.parse(plain);
      } catch {
        continue;
      }
      if (row.scope_key.startsWith('enterprise_meta::')) {
        snapshot.tenantsMeta[row.scope_key.slice('enterprise_meta::'.length)] = parsed;
      } else if (row.scope_key.startsWith('categories::')) {
        snapshot.categories[row.scope_key.slice('categories::'.length)] = parsed;
      } else if (row.scope_key.startsWith('units::')) {
        snapshot.orgs[row.scope_key.slice('units::'.length)] = parsed;
      } else if (row.scope_key.startsWith('apps::')) {
        snapshot.apps[row.scope_key.slice('apps::'.length)] = parsed;
      } else if (row.scope_key === 'all_enterprises' && Array.isArray(parsed)) {
        snapshot.allTenants = parsed;
      } else if (row.scope_key === 'license_plans' && Array.isArray(parsed)) {
        snapshot.licensePlans = parsed;
      } else if (row.scope_key === 'last_synced_at') {
        snapshot.lastSyncedAt = Number(parsed || 0);
      }
    }
    return snapshot;
  }

  async saveFullSnapshot(config: SystemVaultConfig): Promise<void> {
    const db = await this.ensureOpen();
    db.withTransactionSync(() => {
      for (const [tenantId, meta] of Object.entries(config.tenantsMeta || {})) {
        this.writePolicyRow(db, `enterprise_meta::${tenantId}`, meta);
      }
      for (const [tenantId, cats] of Object.entries(config.categories || {})) {
        this.writePolicyRow(db, `categories::${tenantId}`, cats);
      }
      for (const [tenantId, orgs] of Object.entries(config.orgs || {})) {
        this.writePolicyRow(db, `units::${tenantId}`, orgs);
      }
      for (const [tenantId, apps] of Object.entries(config.apps || {})) {
        this.writePolicyRow(db, `apps::${tenantId}`, apps);
      }
      if (Array.isArray(config.allTenants)) {
        this.writePolicyRow(db, 'all_tenants', config.allTenants);
      }
      if (Array.isArray(config.licensePlans)) {
        this.writePolicyRow(db, 'license_plans', config.licensePlans);
      }
      if (config.lastSyncedAt) {
        this.writePolicyRow(db, 'last_synced_at', config.lastSyncedAt);
      }
    });
    // Sync normalized relational tables
    if (Array.isArray(config.allTenants) && config.allTenants.length > 0) {
      await this.setAllTenants(config.allTenants);
    }
    for (const [tenantId, orgs] of Object.entries(config.orgs || {})) {
      await this.setOrgs(tenantId, orgs);
    }
    for (const [tenantId, apps] of Object.entries(config.apps || {})) {
      await this.setApps(tenantId, apps);
    }
    for (const [tenantId, cats] of Object.entries(config.categories || {})) {
      await this.setCategories(tenantId, cats);
    }
  }
}

export const configVaultDb = new ConfigVaultDb();
