import { NO_LIMIT } from './ticketSla';

/**
 * The D1 schema is checked with one small read per isolate instead of replaying every CREATE/ALTER.
 * Raise SCHEMA_VERSION whenever `ensureD1Schema`, `ensureEnterpriseNaming` or an index below changes.
 */
export const SCHEMA_VERSION = 3;

const ACCESS_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_whitedesk_admins_blind ON whitedesk_admins(blind_id)',
  'CREATE INDEX IF NOT EXISTS idx_whitedesk_admins_role ON whitedesk_admins(role)',
  'CREATE INDEX IF NOT EXISTS idx_whitedesk_bindings_enterprise ON whitedesk_user_bindings(enterprise_blind_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_whitedesk_enterprises_founder ON whitedesk_enterprises(is_founder_enterprise)',
  'CREATE INDEX IF NOT EXISTS idx_transient_unassigned ON transient_messages(enterprise_blind_id) WHERE is_unassigned = 1',
];

/** Fails when a step of the migration did not take effect, so the version is not recorded too early. */
const REQUIRED_COLUMNS = [
  'SELECT enterprise_blind_id, unit_id, needs_reencrypt_for, sender_pub_key, key_envelopes, pending_admins FROM transient_messages LIMIT 0',
  'SELECT enterprise_blind_id, unit_id, pub_key, status FROM whitedesk_user_bindings LIMIT 0',
  'SELECT enterprise_blind_id, unit_id, authority_sig, signed_by_blind_id, signed_by_pub_key, signed_at, duty_status, last_duty_update FROM whitedesk_admins LIMIT 0',
  'SELECT enterprise_blind_id, unit_id, code_prefix, invited_alias, pre_reg_id, wdrun_sealed_code, target_blind_id, claim_tx_id, created_by_blind_id FROM whitedesk_recovery_hashes LIMIT 0',
  'SELECT enterprise_blind_id, enterprise_name, target_unit_id, candidate_pub_key FROM whitedesk_approvals LIMIT 0',
  'SELECT is_founder_enterprise, is_test_enterprise, allow_role_downgrade, description FROM whitedesk_enterprises LIMIT 0',
  'SELECT caller_blind_id, callee_blind_id FROM ephemeral_signals LIMIT 0',
  'SELECT unit_id FROM whitedesk_units LIMIT 0',
  'SELECT unit_id FROM whitedesk_apps LIMIT 0',
  'SELECT unit_id FROM whitedesk_categories LIMIT 0',
  'SELECT unit_id FROM whitedesk_admin_preregistrations LIMIT 0',
  'SELECT unit_id FROM whitedesk_ticket_ratings LIMIT 0',
  'SELECT enterprise_blind_id, app_id FROM whitedesk_app_requests LIMIT 0',
  'SELECT unit_id FROM whitedesk_sdk_bridges LIMIT 0',
  'SELECT file_transfer_limit, no_attachment_limit FROM whitedesk_license_plans LIMIT 0',
  'SELECT nonce FROM whitedesk_request_nonces LIMIT 0',
  'SELECT blind_id FROM whitedesk_public_keys LIMIT 0',
  'SELECT id, enterprise_blind_id FROM whitedesk_system_logs LIMIT 0',
  'SELECT job_id, initiator_pub_key, directive, signature, expires_at FROM whitedesk_harvest_jobs LIMIT 0',
  'SELECT job_id, blind_id, role, alias, status, signalled_at, parts, manifest FROM whitedesk_harvest_targets LIMIT 0',
  'SELECT ticket_id, owner_blind_id, admin_blind_id, stage, passed_admins, due_at, signalled FROM whitedesk_ticket_sla LIMIT 0',
];

/**
 * Before version 2 a break was stored as `is_active = 0`, which took the authority away as well.
 * Runs once: later `is_active = 0` really means a disabled admin. The Founder starts on a break until he turns it off.
 */
export async function separateBreakFromAuthority(db: D1Database): Promise<void> {
  const known = await db
    .prepare('SELECT version FROM whitedesk_schema_meta WHERE id = 1')
    .first<{ version: number }>()
    .catch(() => null);
  if (Number(known?.version || 0) >= 2) return;
  try {
    await db.prepare('UPDATE whitedesk_admins SET is_active = 1, snooze_until = ? WHERE is_active = 0').bind(NO_LIMIT).run();
    await db
      .prepare("UPDATE whitedesk_admins SET snooze_until = ? WHERE role = 'founder' AND COALESCE(snooze_until, 0) = 0")
      .bind(NO_LIMIT)
      .run();
  } catch {}
}

const NOW_MS = "(CAST(strftime('%s', 'now') AS INTEGER) * 1000)";

/** The same unit, app, category or ticket id may exist in two enterprises: these rows are unique per enterprise. */
const ENTERPRISE_SCOPED: Array<{ table: string; id: string; columns: string[]; key: 'PRIMARY KEY' | 'UNIQUE'; indexes?: string[] }> = [
  {
    table: 'whitedesk_units',
    id: 'unit_id',
    key: 'PRIMARY KEY',
    columns: [
      'unit_id TEXT NOT NULL',
      'enterprise_blind_id TEXT NOT NULL',
      'name TEXT NOT NULL',
      'public_key TEXT',
      'created_by TEXT',
      `created_at INTEGER DEFAULT ${NOW_MS}`,
    ],
  },
  {
    table: 'whitedesk_apps',
    id: 'app_id',
    key: 'PRIMARY KEY',
    columns: [
      'app_id TEXT NOT NULL',
      "enterprise_blind_id TEXT NOT NULL DEFAULT 'default'",
      "unit_id TEXT DEFAULT 'default'",
      'app_blind_id TEXT',
      'name TEXT NOT NULL',
      'description TEXT',
      "icon TEXT DEFAULT 'HelpCircle'",
      'is_active INTEGER DEFAULT 1',
      `created_at INTEGER DEFAULT ${NOW_MS}`,
    ],
  },
  {
    table: 'whitedesk_categories',
    id: 'category_id',
    key: 'PRIMARY KEY',
    columns: [
      'category_id TEXT NOT NULL',
      "enterprise_blind_id TEXT NOT NULL DEFAULT 'default'",
      "unit_id TEXT NOT NULL DEFAULT 'default'",
      "app_id TEXT NOT NULL DEFAULT 'all'",
      "scope_type TEXT NOT NULL DEFAULT 'app'",
      'name_tr TEXT',
      'name_en TEXT',
      "categories TEXT DEFAULT '[]'",
      'is_active INTEGER DEFAULT 1',
      "created_at TEXT DEFAULT (datetime('now'))",
      "updated_at TEXT DEFAULT (datetime('now'))",
    ],
    indexes: [
      'CREATE INDEX IF NOT EXISTS idx_whitedesk_categories_lookup ON whitedesk_categories(enterprise_blind_id, app_id, is_active)',
    ],
  },
  {
    table: 'whitedesk_ticket_ratings',
    id: 'ticket_id',
    key: 'UNIQUE',
    columns: [
      'id INTEGER PRIMARY KEY AUTOINCREMENT',
      'ticket_id TEXT NOT NULL',
      'enterprise_blind_id TEXT NOT NULL',
      'admin_blind_id TEXT NOT NULL',
      'admin_white_id TEXT',
      "unit_id TEXT DEFAULT 'default'",
      'score INTEGER NOT NULL CHECK (score >= 1 AND score <= 5)',
      'feedback_note TEXT',
      `created_at INTEGER DEFAULT ${NOW_MS}`,
    ],
    indexes: ['CREATE INDEX IF NOT EXISTS idx_whitedesk_ratings_admin ON whitedesk_ticket_ratings(admin_blind_id)'],
  },
  {
    table: 'whitedesk_app_requests',
    id: 'app_id',
    key: 'UNIQUE',
    columns: [
      'id INTEGER PRIMARY KEY AUTOINCREMENT',
      "enterprise_blind_id TEXT NOT NULL DEFAULT ''",
      'app_id TEXT NOT NULL',
      'app_name TEXT NOT NULL',
      'description TEXT',
      'requestor_id TEXT NOT NULL',
      "status TEXT DEFAULT 'pending'",
      `created_at INTEGER DEFAULT ${NOW_MS}`,
      'reviewed_at INTEGER',
      'reviewed_by TEXT',
    ],
  },
];

async function isEnterpriseScoped(db: D1Database, table: string, id: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .bind(table)
    .first<{ sql: string }>();
  return new RegExp(`(PRIMARY KEY|UNIQUE)\\s*\\(\\s*enterprise_blind_id\\s*,\\s*${id}\\s*\\)`, 'i').test(String(row?.sql || ''));
}

/**
 * SQLite cannot change a key in place: copy into a new table, then swap. Each table is one D1 batch, so it is
 * either completely replaced or left as it was. Columns this version does not know are carried along.
 */
export async function scopeIdsToEnterprise(db: D1Database): Promise<void> {
  for (const { table, id, columns, key, indexes } of ENTERPRISE_SCOPED) {
    try {
      const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string; type: string }>();
      const present = results || [];
      if (present.length > 0 && (await isEnterpriseScoped(db, table, id))) continue;
      const known = new Set(columns.map((c) => c.split(' ')[0]));
      const extra = present.filter((c) => !known.has(c.name)).map((c) => `"${c.name}" ${c.type}`);
      const body = [...columns, ...extra, `${key} (enterprise_blind_id, ${id})`].join(', ');
      if (present.length === 0) {
        await db.prepare(`CREATE TABLE IF NOT EXISTS ${table} (${body})`).run();
      } else {
        const names = present.map((c) => `"${c.name}"`).join(', ');
        await db.batch([
          db.prepare(`DROP TABLE IF EXISTS ${table}_scoped`),
          db.prepare(`CREATE TABLE ${table}_scoped (${body})`),
          db.prepare(`INSERT INTO ${table}_scoped (${names}) SELECT ${names} FROM ${table}`),
          db.prepare(`DROP TABLE ${table}`),
          db.prepare(`ALTER TABLE ${table}_scoped RENAME TO ${table}`),
        ]);
      }
      for (const sql of indexes || []) await db.prepare(sql).run();
    } catch (e) {
      console.warn(`[schema] ${table} not scoped to the enterprise:`, e);
    }
  }
  try {
    await db
      .prepare(
        `UPDATE whitedesk_app_requests SET enterprise_blind_id = COALESCE(
           (SELECT enterprise_blind_id FROM whitedesk_admins WHERE blind_id = requestor_id OR white_id = requestor_id LIMIT 1),
           (SELECT enterprise_blind_id FROM whitedesk_user_bindings WHERE user_blind_id = requestor_id), '')
         WHERE enterprise_blind_id = ''`
      )
      .run();
  } catch {}
}

let currentInIsolate = false;
let checkedInIsolate = false;

export async function isSchemaCurrent(db: D1Database): Promise<boolean> {
  if (checkedInIsolate) return currentInIsolate;
  checkedInIsolate = true;
  try {
    const row = await db.prepare('SELECT version FROM whitedesk_schema_meta WHERE id = 1').first<{ version: number }>();
    currentInIsolate = Number(row?.version || 0) >= SCHEMA_VERSION;
  } catch {
    currentInIsolate = false; // the table does not exist yet
  }
  return currentInIsolate;
}

export async function createAccessIndexes(db: D1Database): Promise<void> {
  for (const sql of ACCESS_INDEXES) {
    try {
      await db.prepare(sql).run();
    } catch {}
  }
}

/** Records the version only when every needed column really exists; otherwise the next isolate tries again. */
export async function markSchemaCurrent(db: D1Database): Promise<void> {
  try {
    for (const sql of REQUIRED_COLUMNS) await db.prepare(sql).all();
    for (const { table, id } of ENTERPRISE_SCOPED) {
      if (!(await isEnterpriseScoped(db, table, id))) return;
    }
    const { results } = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN
         ('idx_whitedesk_admins_blind', 'idx_whitedesk_admins_role', 'idx_whitedesk_bindings_enterprise', 'idx_whitedesk_enterprises_founder', 'idx_transient_unassigned')`
      )
      .all<{ name: string }>();
    if ((results || []).length < ACCESS_INDEXES.length) return;
    await db
      .prepare('CREATE TABLE IF NOT EXISTS whitedesk_schema_meta (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, updated_at INTEGER NOT NULL)')
      .run();
    await db
      .prepare(
        `INSERT INTO whitedesk_schema_meta (id, version, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`
      )
      .bind(SCHEMA_VERSION, Date.now())
      .run();
    currentInIsolate = true;
  } catch (e) {
    console.warn('[schema] not recorded as current:', e);
  }
}
