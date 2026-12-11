/**
 * D1 naming migration (`npm run test:naming`): starts from the legacy schema (tenant_*, org_*),
 * sends one request to the real Worker and proves that tables/columns are renamed with all rows intact,
 * that legacy request names are still accepted and that responses carry both names.
 * Runs fully in memory; nothing reaches the network.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'whitedesk-naming-'));
const SECRET = 'ci_naming_secret';

function d1(db: DatabaseSync) {
  const stmt = (sql: string, binds: any[] = []): any => ({
    bind: (...a: any[]) => stmt(sql, a),
    runSync: () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...binds).changes || 0) } }),
    async run() { return this.runSync(); },
    async first(col?: string) {
      const r = db.prepare(sql).get(...binds) as any;
      return r ? (col ? r[col] : { ...r }) : null;
    },
    async all() { return { results: db.prepare(sql).all(...binds).map((r: any) => ({ ...r })) }; },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    async exec(sql: string) { db.exec(sql); return { count: 1 }; },
    async batch(list: any[]) {
      db.exec('BEGIN');
      try { const out = list.map((s) => s.runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

async function main() {
  const esbuild = await import(
    pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'node_modules', 'esbuild', 'lib', 'main.js')).href
  );
  const out = path.join(TMP, 'worker.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'cloudflare-worker', 'src', 'index.ts')],
    bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'],
    conditions: ['worker', 'browser', 'import', 'default'], outfile: out, logLevel: 'silent',
    nodePaths: [path.join(ROOT, 'node_modules'), path.join(ROOT, 'cloudflare-worker', 'node_modules')],
  });
  const worker = (await import(pathToFileURL(out).href)).default;

  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'legacy_d1_schema.sql'), 'utf8'));
  const now = Date.now();
  db.exec(`
    INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, org_pub, is_founder_tenant, created_at) VALUES ('ent_a', 'A', '', 0, ${now});
    INSERT INTO whitedesk_orgs (org_id, enterprise_blind_id, name) VALUES ('merkez', 'ent_a', 'Merkez'), ('saha', 'ent_a', 'Saha');
    INSERT INTO whitedesk_apps (app_id, enterprise_blind_id, org_id, name) VALUES ('app1', 'ent_a', 'saha', 'App 1');
    INSERT INTO whitedesk_categories (category_id, enterprise_blind_id, org_id, app_id, name_tr, categories) VALUES ('fatura', 'ent_a', 'saha', 'app1', 'Fatura', '[{"id":"fatura"}]');
    INSERT INTO whitedesk_ticket_ratings (ticket_id, enterprise_blind_id, admin_blind_id, score, feedback_note) VALUES ('t1', 'ent_a', 'adm1', 4, 'iyi');
    INSERT INTO whitedesk_app_requests (app_id, app_name, requestor_id) VALUES ('erp', 'ERP', 'usr1');
    INSERT INTO whitedesk_system_logs (module, event_code, created_at) VALUES ('system', 'OLD', 1);
    INSERT INTO whitedesk_admins (white_id, blind_id, enterprise_blind_id, org_id, role) VALUES ('adm1', 'adm1', 'ent_a', 'saha', 'admin');
    INSERT INTO whitedesk_user_bindings (user_blind_id, tenant_blind_id, org_id) VALUES ('usr1', 'ent_a', 'saha');
    INSERT INTO whitedesk_approvals (type, tenant_blind_id, candidate_blind_id, target_org_id) VALUES ('delete_org', 'ent_a', 'adm1', 'saha');
  `);
  const tables = ['whitedesk_orgs', 'whitedesk_apps', 'whitedesk_admins', 'whitedesk_user_bindings', 'whitedesk_approvals', 'whitedesk_categories', 'whitedesk_ticket_ratings', 'whitedesk_app_requests'];
  const count = (t: string) => Number((db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as any).c);
  const before = Object.fromEntries(tables.map((t) => [t.replace('whitedesk_orgs', 'whitedesk_units'), count(t)]));

  const env = { DB: d1(db), WDRUN_ADMIN_SECRET: SECRET };
  const call = async (method: string, p: string, body?: any) => {
    const res = await worker.fetch(
      new Request(`https://worker.local${p}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': SECRET },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      { waitUntil() {} }
    );
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name);

  assert.equal((await call('GET', '/api/health')).status, 200);
  console.log('  [PASS] Worker answers on the legacy schema');

  assert.equal(cols('whitedesk_orgs').length, 0, 'old table gone');
  for (const [t, n] of Object.entries(before)) assert.equal(count(t), n, `${t} row count`);
  for (const t of ['whitedesk_units', 'whitedesk_apps', 'whitedesk_admins', 'whitedesk_user_bindings', 'whitedesk_recovery_hashes', 'whitedesk_categories', 'transient_messages']) {
    assert.ok(cols(t).includes('unit_id') && !cols(t).includes('org_id'), `${t} columns: ${cols(t)}`);
    assert.ok(!cols(t).includes('org_blind_id'), `${t}.org_blind_id dropped`);
  }
  assert.ok(cols('whitedesk_approvals').includes('target_unit_id'));
  const val = (sql: string) => Object.values(db.prepare(sql).get() as any)[0];
  assert.equal(val(`SELECT name FROM whitedesk_units WHERE unit_id = 'saha'`), 'Saha');
  for (const [t, key] of [['whitedesk_apps', 'app_id'], ['whitedesk_admins', 'white_id'], ['whitedesk_user_bindings', 'user_blind_id']]) {
    assert.equal(val(`SELECT unit_id FROM ${t} WHERE ${key} IN ('app1', 'adm1', 'usr1')`), 'saha', `${t} value kept`);
  }
  assert.equal(val(`SELECT target_unit_id FROM whitedesk_approvals`), 'saha');
  console.log('  [PASS] tables and columns renamed, every row and value kept');

  for (const [field, unit] of [['org_id', 'saha'], ['unit_id', 'merkez']]) {
    const r = await call('POST', '/api/codes/create', { type: 'user', enterprise_blind_id: 'ent_a', [field]: unit, max_uses: 3 });
    assert.equal(r.status, 200, r.text);
    assert.equal(val(`SELECT unit_id FROM whitedesk_recovery_hashes ORDER BY rowid DESC LIMIT 1`), unit, field);
  }
  console.log('  [PASS] request field accepted as unit_id and as legacy org_id');

  const listed = await call('GET', '/api/codes/list?enterprise_blind_id=ent_a');
  assert.equal(listed.status, 200, listed.text);
  const row = (listed.json.codes || listed.json.results || listed.json.rows)[0];
  assert.ok(row.unit_id && row.org_id === row.unit_id, JSON.stringify(Object.keys(row)));
  assert.ok(row.enterprise_blind_id && row.tenant_blind_id === row.enterprise_blind_id, 'legacy tenant_blind_id');
  console.log('  [PASS] responses carry the new names and legacy org_id / tenant_blind_id');

  db.exec(`
    INSERT INTO whitedesk_units (unit_id, enterprise_blind_id, name) VALUES ('saha', 'ent_b', 'Saha B');
    INSERT INTO whitedesk_apps (app_id, enterprise_blind_id, name) VALUES ('app1', 'ent_b', 'App B');
    INSERT INTO whitedesk_categories (category_id, enterprise_blind_id) VALUES ('fatura', 'ent_b');
    INSERT INTO whitedesk_ticket_ratings (ticket_id, enterprise_blind_id, admin_blind_id, score) VALUES ('t1', 'ent_b', 'x', 1);
    INSERT INTO whitedesk_app_requests (app_id, enterprise_blind_id, app_name, requestor_id) VALUES ('erp', 'ent_b', 'ERP', 'x');
  `);
  for (const t of ['units', 'apps', 'categories', 'ticket_ratings', 'app_requests']) {
    assert.equal(Number(val(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'whitedesk_${t}_scoped'`)), 0);
  }
  assert.throws(() => db.exec("INSERT INTO whitedesk_units (unit_id, enterprise_blind_id, name) VALUES ('saha', 'ent_a', 'x')"), /UNIQUE/);
  assert.equal(val(`SELECT name_tr || categories FROM whitedesk_categories WHERE enterprise_blind_id = 'ent_a'`), 'Fatura[{"id":"fatura"}]');
  assert.equal(val(`SELECT score || feedback_note FROM whitedesk_ticket_ratings WHERE enterprise_blind_id = 'ent_a'`), '4iyi');
  assert.equal(val(`SELECT enterprise_blind_id FROM whitedesk_app_requests WHERE requestor_id = 'usr1'`), 'ent_a', 'old request gets its enterprise');
  assert.equal(Number(val('SELECT version FROM whitedesk_schema_meta')), 2);
  assert.equal(Number(val("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('idx_whitedesk_categories_lookup', 'idx_whitedesk_ratings_admin')")), 2);
  console.log('  [PASS] unit, app, category, ticket and request ids are unique per enterprise, old rows kept');

  console.log('\nNaming migration: all checks passed.\n');
}

main()
  .then(() => fs.rmSync(TMP, { recursive: true, force: true }))
  .catch((e) => {
    console.error('  [FAIL]', e?.message || e);
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(1);
  });
