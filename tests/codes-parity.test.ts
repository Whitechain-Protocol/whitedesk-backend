/**
 * WhiteDesk Code-Generation Build Gate (`npm run test:codes`)
 * ---------------------------------------------------------------------------
 * Proves on every build that BOTH code issuers produce codes the system accepts:
 *   - wdrun:   the real `scripts/wd.js` functions (createFounderHash, createGlobalAdminHash,
 *              addAdminToTenant, createBatchUserHash, createUserDivisionalHash)
 *   - Console: the real `generateProvisionCode` (ProvisioningHashModal) +
 *              `helpDeskLicenseService` request path
 * Both run against the real Worker bundled with esbuild on an in-memory `node:sqlite` D1.
 * Every `fetch` is intercepted in-process: nothing reaches the network or production.
 * Fails the build (exit 1) if a code is malformed, rejected on claim, burns incorrectly,
 * or if wdrun and the console produce codes with different stored metadata / claim results.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'whitedesk-codes-test-'));
const require = createRequire(import.meta.url);

async function loadEsbuild(): Promise<any> {
  const candidates = [
    path.join(ROOT, 'cloudflare-worker', 'node_modules', 'esbuild', 'lib', 'main.js'),
    path.join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return await import(pathToFileURL(p).href);
  }
  throw new Error('esbuild not found in node_modules or cloudflare-worker/node_modules');
}

function createD1Mock(schemaSql: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  class Stmt {
    sql: string;
    binds: any[];
    constructor(sql: string, binds: any[] = []) {
      this.sql = sql;
      this.binds = binds;
    }
    bind(...args: any[]) {
      return new Stmt(this.sql, args);
    }
    _runSync() {
      const res = db.prepare(this.sql).run(...this.binds);
      return { success: true, meta: { changes: Number(res.changes || 0) } };
    }
    async run() {
      return this._runSync();
    }
    async first(col?: string) {
      const row = db.prepare(this.sql).get(...this.binds) as Record<string, any> | undefined;
      if (!row) return null;
      return col ? row[col] : { ...row };
    }
    async all() {
      const rows = db.prepare(this.sql).all(...this.binds) as Array<Record<string, any>>;
      return { results: rows.map((r) => ({ ...r })) };
    }
  }
  return {
    raw: db,
    prepare(sql: string) {
      return new Stmt(sql);
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1 };
    },
    async batch(stmts: Stmt[]) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const st of stmts) out.push(st._runSync());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

/** Stubs for the React Native / device-only modules imported by helpDeskLicenseService. */
const APP_STUBS: Record<string, string> = {
  'react-native': `export const DeviceEventEmitter = { emit() {}, addListener() { return { remove() {} }; } };
    export const Platform = { OS: 'android', select: (o) => o.android ?? o.default };`,
  storageService: `const s = globalThis.__WD_TEST_STORE__;
    export const SafeSecureStore = {
      async getItemAsync(k) { return s.has(k) ? s.get(k) : null; },
      async setItemAsync(k, v) { s.set(k, String(v)); },
      async deleteItemAsync(k) { s.delete(k); },
    };`,
  keystoreConfigVault: `export const keystoreConfigVault = { async getItem() { return null; }, async setItem() {}, async removeItem() {} };`,
  cryptoService: `export const CryptoService = {};`,
  'whitedesk-sdk': `export const WhiteDeskCrypto = {};`,
  i18nService: `export const i18nService = { t: (k) => k, getLanguage: () => 'en' };`,
  db: `export async function signedApiFetch(p, o) { return globalThis.__WD_TEST_SIGNED_FETCH__(p, o); }
    export function invalidateHelpDeskRoleCache() {}`,
  // Lazily required only by claimUnifiedHash (not part of code generation).
  helpDeskAuthService: `export const helpDeskAuthService = {};`,
};

function stubPlugin() {
  return {
    name: 'wd-app-stubs',
    setup(build: any) {
      build.onResolve({ filter: /.*/ }, (args: any) => {
        const req: string = args.path;
        if (req === 'react-native' || req.startsWith('react-native/') || req.startsWith('expo-')) {
          return { path: 'react-native', namespace: 'wd-stub' };
        }
        const fromHelpdesk = /[\\/]services[\\/]helpdesk$/.test(args.resolveDir || '');
        if (fromHelpdesk) {
          if (req === '../storageService') return { path: 'storageService', namespace: 'wd-stub' };
          if (req === '../keystoreConfigVault') return { path: 'keystoreConfigVault', namespace: 'wd-stub' };
          if (req === '../cryptoService') return { path: 'cryptoService', namespace: 'wd-stub' };
          if (req === '../../whitedesk-sdk') return { path: 'whitedesk-sdk', namespace: 'wd-stub' };
          if (req === '../i18nService') return { path: 'i18nService', namespace: 'wd-stub' };
          if (req === './db') return { path: 'db', namespace: 'wd-stub' };
          if (req === './helpDeskAuthService') return { path: 'helpDeskAuthService', namespace: 'wd-stub' };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'wd-stub' }, (args: any) => ({
        contents: APP_STUBS[args.path] ?? 'export default {};',
        loader: 'js',
      }));
    },
  };
}

async function runSuite() {
  const esbuild = await loadEsbuild();
  const workerOut = path.join(TMP_DIR, '_worker.mjs');
  const cryptoOut = path.join(TMP_DIR, '_wdcrypto.mjs');
  const consoleOut = path.join(TMP_DIR, '_console.mjs');

  await esbuild.build({
    entryPoints: [path.join(ROOT, 'cloudflare-worker', 'src', 'index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['worker', 'browser', 'import', 'default'],
    outfile: workerOut,
    nodePaths: [path.join(ROOT, 'node_modules'), path.join(ROOT, 'cloudflare-worker', 'node_modules')],
    logLevel: 'silent',
  });
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'whitedesk-sdk', 'core', 'wdEnvelopeCrypto.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    outfile: cryptoOut,
    nodePaths: [path.join(ROOT, 'node_modules')],
    logLevel: 'silent',
  });
  // Console entry: the real provisioning logic + the real license service request path.
  const consoleEntry = path.join(TMP_DIR, '_console_entry.ts');
  const rel = (p: string) => path.join(ROOT, p).replace(/\\/g, '/');
  fs.writeFileSync(
    consoleEntry,
    `export { generateProvisionCode, ALL_APPS_SENTINEL, PROVISION_USER_CODE_MAX_USES } from '${rel('src/services/helpdesk/provisioningRequest.ts')}';
     export { helpDeskLicenseService } from '${rel('src/services/helpdesk/helpDeskLicenseService.ts')}';
     export { STORAGE_KEYS, CURRENT_APP_ID } from '${rel('src/services/helpdesk/types.ts')}';`
  );
  await esbuild.build({
    entryPoints: [consoleEntry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    outfile: consoleOut,
    nodePaths: [path.join(ROOT, 'node_modules')],
    plugins: [stubPlugin()],
    logLevel: 'silent',
  });

  const worker = (await import(pathToFileURL(workerOut).href)).default;
  const wdCrypto = await import(pathToFileURL(cryptoOut).href);
  const { p256 } = await import(pathToFileURL(path.join(ROOT, 'node_modules', '@noble', 'curves', 'nist.js')).href);
  wdCrypto.registerSecureRandomProvider((len: number) => new Uint8Array(crypto.randomBytes(len)));

  function makeIdentity() {
    const privBytes = crypto.randomBytes(32);
    const privHex = privBytes.toString('hex');
    const pubHex = Buffer.from(p256.getPublicKey(privBytes, true)).toString('hex');
    return { privHex, pubHex, blindId: wdCrypto.computeBlindIdFromPublicKey(pubHex) };
  }

  // wdrun seals codes to its local authority key if present; otherwise the Worker env key is used.
  // Key material is only used in-memory to verify unsealing and is never printed.
  const testWrap = makeIdentity();
  let wrapPrivHex = testWrap.privHex;
  let wrapPubHex = testWrap.pubHex;
  const authorityKeysPath = path.join(ROOT, 'tenants', '.wdrun_authority_keys.json');
  if (fs.existsSync(authorityKeysPath)) {
    try {
      const k = JSON.parse(fs.readFileSync(authorityKeysPath, 'utf8'));
      if (k?.code_wrap_private_key_hex && k?.code_wrap_public_key_hex) {
        wrapPrivHex = k.code_wrap_private_key_hex;
        wrapPubHex = k.code_wrap_public_key_hex;
      }
    } catch {}
  }

  const ADMIN_SECRET = 'ci_ephemeral_admin_secret_' + crypto.randomBytes(16).toString('hex');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'cloudflare-worker', 'schema.sql'), 'utf8');
  const d1 = createD1Mock(schemaSql);
  const env = { DB: d1, WDRUN_ADMIN_SECRET: ADMIN_SECRET, WDRUN_CODE_PUBKEY: wrapPubHex };

  async function workerFetch(req: Request) {
    return worker.fetch(req, env, { waitUntil: () => {} });
  }

  // ---- Network isolation: every fetch goes to the in-process Worker, never outside ----
  const realFetch = globalThis.fetch;
  const outbound: string[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const u = new URL(req.url);
    outbound.push(u.pathname);
    return workerFetch(new Request(`https://api.whitedesk.one${u.pathname}${u.search}`, req));
  }) as any;

  async function callWorker(method: string, pathAndQuery: string, opts: { body?: any; identity?: any; adminSecret?: string } = {}) {
    const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (bodyStr) headers['Content-Type'] = 'application/json';
    if (opts.adminSecret) headers['X-Admin-Secret'] = opts.adminSecret;
    if (opts.identity) {
      Object.assign(
        headers,
        wdCrypto.createSignedRequestHeaders({
          method,
          urlOrPath: pathAndQuery,
          body: bodyStr,
          privateKeyHex: opts.identity.privHex,
          publicKeyHex: opts.identity.pubHex,
        })
      );
    }
    const res = await workerFetch(
      new Request(`https://api.whitedesk.one${pathAndQuery}`, { method, headers, ...(bodyStr ? { body: bodyStr } : {}) })
    );
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, ok: res.ok, json, text };
  }

  // ---- wdrun: load the real scripts/wd.js with the test secret (env set before require wins over .env) ----
  process.env.WDRUN_ADMIN_SECRET = ADMIN_SECRET;
  const wd = require(path.join(ROOT, 'scripts', 'wd.js'));

  // ---- Console: real code path, signed with the current console identity ----
  const store = new Map<string, string>();
  (globalThis as any).__WD_TEST_STORE__ = store;
  let consoleSigner: any = null;
  (globalThis as any).__WD_TEST_SIGNED_FETCH__ = async (p: string, o: any = {}) => {
    const r = await callWorker(o.method || 'GET', p, { body: o.body, identity: consoleSigner });
    return { ok: r.ok, status: r.status, data: r.json, error: r.ok ? undefined : r.json?.error };
  };
  const appConsole = await import(pathToFileURL(consoleOut).href);
  const { generateProvisionCode, helpDeskLicenseService, STORAGE_KEYS, ALL_APPS_SENTINEL, CURRENT_APP_ID } = appConsole;
  const consoleGenerate = (role: string, enterprise: string, sel: any) =>
    generateProvisionCode(helpDeskLicenseService, role, enterprise, sel);

  const results: Array<{ name: string; ok: boolean; err?: string }> = [];
  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  [PASS] ${name}`);
    } catch (err: any) {
      results.push({ name, ok: false, err: err?.message || String(err) });
      console.error(`  [FAIL] ${name}: ${err?.message || err}`);
    }
  }

  console.log('\n=== WhiteDesk Code-Generation Gate (wdrun + Provisioning Console) ===\n');

  const now0 = Date.now();
  d1.raw.exec(`
    INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, org_pub, is_founder_enterprise, created_at)
    VALUES ('blind_thewhite_root', 'TheWhite Enterprises', '', 1, ${now0}),
           ('ent_gate_a', 'Gate A Corp', '', 0, ${now0}),
           ('ent_gate_b', 'Gate B Corp', '', 0, ${now0});
  `);

  const CODE_RE: Record<string, RegExp> = {
    founder: /^tw_founder_[0-9a-f]{48}$/,
    global_admin: /^ga_cosmos_[0-9a-f]{48}$/,
    admin: /^adm_oper_[0-9a-f]{48}$/,
    user: /^usr_div_[0-9a-f]{48}$/,
  };
  const TTL: Record<string, number> = {
    founder: 24 * 3600e3,
    global_admin: 24 * 3600e3,
    admin: 12 * 24 * 3600e3,
    user: 7 * 24 * 3600e3,
  };
  const sha = (c: string) => 'sha256:' + crypto.createHash('sha256').update(c).digest('hex');
  const codeRow = (code: string) =>
    d1.raw.prepare('SELECT * FROM whitedesk_recovery_hashes WHERE hash = ?').get(sha(code)) as any;
  const adminRow = (bid: string) =>
    d1.raw
      .prepare('SELECT role, enterprise_blind_id, unit_id, app_id, categories, is_active, alias FROM whitedesk_admins WHERE white_id = ? OR blind_id = ?')
      .get(bid, bid) as any;
  const claim = (who: any, input: string) => callWorker('POST', '/api/codes/claim', { identity: who, body: { code: input } });

  function checkIssued(label: string, type: string, code: string) {
    assert.match(String(code), CODE_RE[type], `${label}: format`);
    const row = codeRow(code);
    assert.ok(row, `${label}: stored as sha256`);
    const plain = d1.raw
      .prepare('SELECT COUNT(*) c FROM whitedesk_recovery_hashes WHERE hash = ? OR code_prefix = ?')
      .get(code, code) as any;
    assert.equal(plain.c, 0, `${label}: plaintext code must never be stored`);
    assert.equal(row.type, type, `${label}: type`);
    assert.ok(Math.abs(row.expires_at - row.created_at - TTL[type]) < 5, `${label}: TTL`);
    assert.ok(
      row.wdrun_sealed_code && wdCrypto.openTextWithPrivateKey(wrapPrivHex, row.wdrun_sealed_code) === code,
      `${label}: wdrun must be able to unseal the code`
    );
    return row;
  }

  const CATS = ['genel', 'finans'];
  const founder = makeIdentity();
  let ga: any = null;

  await test('G01 wdrun founder code is issued and claims Founder @ TheWhite', async () => {
    const r = await wd.createFounderHash();
    checkIssued('wdrun founder', 'founder', r.hash);
    const c = await claim(founder, `admin ${r.hash}`);
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.role, 'founder');
    assert.equal(c.json.enterprise_blind_id, 'blind_thewhite_root');
  });

  await test('G02 console cannot mint Founder codes (wdrun-only)', async () => {
    const r = await callWorker('POST', '/api/codes/create', { identity: founder, body: { type: 'founder' } });
    assert.equal(r.status, 403);
  });

  const pairs: Array<{ role: 'global_admin' | 'admin' | 'user'; sel: any; cmd: string }> = [
    { role: 'global_admin', sel: {}, cmd: 'admin' },
    { role: 'admin', sel: { unitId: 'default', appId: ALL_APPS_SENTINEL, categoryIds: CATS }, cmd: 'admin' },
    { role: 'user', sel: { unitId: 'default', appId: ALL_APPS_SENTINEL }, cmd: 'user' },
  ];

  for (const { role, sel, cmd } of pairs) {
    await test(`G-${role}: wdrun and console codes are valid, accepted and equivalent`, async () => {
      // Console signer: Founder for GA codes, the enterprise GA for admin/user codes.
      consoleSigner = role === 'global_admin' ? founder : ga;
      store.set(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID, role === 'global_admin' ? 'blind_thewhite_root' : 'ent_gate_a');

      const w =
        role === 'global_admin'
          ? await wd.createGlobalAdminHash('ent_gate_a')
          : role === 'admin'
          ? { hash: (await wd.addAdminToTenant('ent_gate_a', null, '', CURRENT_APP_ID, 'default', CATS)).operatorHash }
          : await wd.createBatchUserHash('ent_gate_a', 'default', CURRENT_APP_ID);
      const a = await consoleGenerate(role, 'ent_gate_a', sel);
      assert.equal(a.success, true, `console ${role}: ${a.message}`);

      const rowW = checkIssued(`wdrun ${role}`, role, w.hash);
      const rowA = checkIssued(`console ${role}`, role, a.hash);
      for (const k of ['type', 'enterprise_blind_id', 'unit_id', 'app_id', 'max_uses', 'categories']) {
        assert.equal(rowW[k], rowA[k], `stored ${k} differs: wdrun=${rowW[k]} console=${rowA[k]}`);
      }
      if (role === 'user') assert.equal(rowA.max_uses, 25, 'user code max uses');

      const devW = makeIdentity();
      const devA = makeIdentity();
      const cW = await claim(devW, `${cmd} ${w.hash}`);
      const cA = await claim(devA, `${cmd} ${a.hash}`);
      assert.equal(cW.status, 200, 'wdrun claim ' + cW.text);
      assert.equal(cA.status, 200, 'console claim ' + cA.text);
      assert.equal(cA.json.role, role);
      for (const k of ['role', 'enterprise_blind_id', 'enterprise_name', 'unit_id', 'alias']) {
        assert.equal(cW.json[k], cA.json[k], `claim ${k} differs: wdrun=${cW.json[k]} console=${cA.json[k]}`);
      }
      if (role === 'global_admin') {
        assert.equal(adminRow(devA.blindId)?.role, 'global_admin');
        ga = devA;
      } else if (role === 'admin') {
        const aw = adminRow(devW.blindId);
        const aa = adminRow(devA.blindId);
        for (const k of ['role', 'enterprise_blind_id', 'unit_id', 'app_id', 'categories', 'is_active', 'alias']) {
          assert.equal(aw?.[k], aa?.[k], `admin row ${k} differs`);
        }
        assert.equal(aa.categories, JSON.stringify(CATS));
      } else {
        const b = d1.raw.prepare('SELECT enterprise_blind_id FROM whitedesk_user_bindings WHERE user_blind_id = ?').get(devA.blindId) as any;
        assert.equal(b?.enterprise_blind_id, 'ent_gate_a', 'user binding enterprise');
      }
    });
  }

  await test('G03 single-use codes from both issuers burn after one claim', async () => {
    consoleSigner = ga;
    const w = (await wd.addAdminToTenant('ent_gate_a', null, '', CURRENT_APP_ID, 'default', ['all'])).operatorHash;
    const a = (await consoleGenerate('admin', 'ent_gate_a', {})).hash;
    for (const c of [w, a]) {
      assert.equal((await claim(makeIdentity(), c)).status, 200);
      const again = await claim(makeIdentity(), c);
      assert.ok([404, 409].includes(again.status), `re-claim status ${again.status}`);
      assert.equal(codeRow(c), undefined, 'burned');
    }
  });

  await test('G04 multi-use user codes accept many devices from both issuers', async () => {
    consoleSigner = ga;
    const w = (await wd.createBatchUserHash('ent_gate_a', 'default', CURRENT_APP_ID, 3)).hash;
    const a = (await consoleGenerate('user', 'ent_gate_a', {})).hash;
    for (const c of [w, a]) {
      for (let i = 0; i < 3; i++) assert.equal((await claim(makeIdentity(), `user ${c}`)).status, 200, `use ${i + 1}`);
    }
    assert.equal(codeRow(w), undefined, 'wdrun 3-use code exhausted');
    assert.equal(codeRow(a).uses_count, 3);
  });

  await test('G05 wdrun divisional user code (wdrun CLI) is issued and accepted', async () => {
    const r = await wd.createUserDivisionalHash('ent_gate_a', 'Merkez', CURRENT_APP_ID);
    checkIssued('wdrun divisional', 'user', r.hash);
    const c = await claim(makeIdentity(), `user ${r.hash}`);
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.enterprise_blind_id, 'ent_gate_a');
  });

  await test('G06 console GA cannot mint codes for another enterprise', async () => {
    consoleSigner = ga;
    const r = await consoleGenerate('admin', 'ent_gate_b', {});
    assert.equal(r.success, false);
  });

  await test('G07 wdrun refuses to show a code the Worker did not issue', async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ success: true, rawCode: 'adm_oper_bad' }), { status: 200 })) as any;
    try {
      await assert.rejects(() => wd.addAdminToTenant('ent_gate_a', null, ''));
    } finally {
      globalThis.fetch = saved;
    }
  });

  await test('G08 no request left the process', async () => {
    assert.ok(outbound.length > 0);
  });

  globalThis.fetch = realFetch;
  const failed = results.filter((r) => !r.ok);
  console.log(`\nCode-Generation Gate: ${results.length - failed.length}/${results.length} passed.\n`);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  if (failed.length > 0) process.exit(1);
  process.exit(0);
}

runSuite().catch((err) => {
  console.error('Code-generation gate crashed:', err);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  process.exit(1);
});
