/**
 * WhiteDesk Ticket Routing Suite (`npm run test:routing`)
 * ---------------------------------------------------------------------------
 * Every "device" has its own P-256 identity and runs the real app code
 * (`helpDeskTicketService.createTicket/createDiscussion`, `helpDeskStationService`, `relayClient`)
 * against the real Worker on an in-memory D1. The recipient device really opens the envelope.
 * Every `fetch` is intercepted in-process: nothing reaches the network or production.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'whitedesk-routing-'));
const G = globalThis as any;

async function loadEsbuild(): Promise<any> {
  for (const base of ['cloudflare-worker', '.']) {
    const p = path.join(ROOT, base, 'node_modules', 'esbuild', 'lib', 'main.js');
    if (fs.existsSync(p)) return await import(pathToFileURL(p).href);
  }
  throw new Error('esbuild not found');
}

function createD1(schemaSql: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  class Stmt {
    sql: string;
    binds: any[];
    constructor(sql: string, binds: any[] = []) {
      this.sql = sql;
      this.binds = binds;
    }
    bind(...a: any[]) {
      return new Stmt(this.sql, a);
    }
    runSync() {
      return { success: true, meta: { changes: Number(db.prepare(this.sql).run(...this.binds).changes || 0) } };
    }
    async run() {
      return this.runSync();
    }
    async first(col?: string) {
      const row = db.prepare(this.sql).get(...this.binds) as any;
      return row ? (col ? row[col] : { ...row }) : null;
    }
    async all() {
      return { results: (db.prepare(this.sql).all(...this.binds) as any[]).map((r) => ({ ...r })) };
    }
  }
  return {
    raw: db,
    prepare: (sql: string) => new Stmt(sql),
    async exec(sql: string) {
      db.exec(sql);
    },
    async batch(stmts: Stmt[]) {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.runSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/** Device-only modules. Everything that decides who receives a ticket is the real code. */
const STUBS: Record<string, string> = {
  // CommonJS so that any named import resolves; unknown members are harmless no-ops
  rn: `const noop = new Proxy(function () {}, { get: (t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : noop), apply: () => undefined, construct: () => ({}) });
    module.exports = new Proxy({ Platform: { OS: 'android', select: (o) => o.android ?? o.default }, NativeModules: { get WhiteDeskNotificationModule() { return globalThis.__DEVICE__?.native; }, get VaultPackModule() { return globalThis.__PACK__; } } },
      { get: (t, k) => (k in t ? t[k] : k === '__esModule' ? false : noop) });`,
  'expo-sqlite': `export const openDatabaseSync = (name, _o, dir) => globalThis.__SQLITE__(dir + '/' + name);`,
  'react-native-blob-util': `export default { fs: globalThis.__FS__ };`,
  storageService: `export const SafeSecureStore = {
      async getItemAsync(k) { const s = globalThis.__DEVICE__.store; return s.has(k) ? s.get(k) : null; },
      async setItemAsync(k, v) { globalThis.__DEVICE__.store.set(k, String(v)); },
      async deleteItemAsync(k) { globalThis.__DEVICE__.store.delete(k); } };`,
  keystoreTicketVault: `export const keystoreTicketVault = { invalidateWarmCache() {},
      async getTickets() { return [...globalThis.__DEVICE__.tickets.values()]; },
      async upsertTicket(t) { globalThis.__DEVICE__.tickets.set(t.id, t); },
      async saveMessages(id, list) { globalThis.__DEVICE__.messages?.set(id, [...list]); },
      async appendMessage(id, m) { const all = globalThis.__DEVICE__.messages; if (all && !(all.get(id) || []).some((x) => x.id === m.id)) all.set(id, [...(all.get(id) || []), m]); },
      async getMessages(id) { return [...(globalThis.__DEVICE__.messages?.get(id) || [])]; },
      async getMessagesWindow(id) { return globalThis.__DEVICE__.messages?.get(id) || []; },
      async deleteTicket(id) { globalThis.__DEVICE__.tickets.delete(id); } };`,
  keystoreConfigVault: `export const keystoreConfigVault = new Proxy({}, { get: () => async () => null });`,
  cryptoService: `import { createSignedRequestHeaders } from '@wd/crypto';
    const id = () => globalThis.__DEVICE__.identity;
    export const CryptoService = {
      async getWhiteId() { return id().blindId; },
      async ensureDeviceIdentity() { const i = id(); return { privateKeyHex: i.privHex, publicKeyHex: i.pubHex, blindId: i.blindId }; },
      async buildSignedHeaders(method, urlOrPath, body) {
        return createSignedRequestHeaders({ method, urlOrPath, body, privateKeyHex: id().privHex, publicKeyHex: id().pubHex }); } };`,
  i18nService: `export const i18nService = { t: (k) => k, getLanguage: () => 'en' };`,
  apiClient: `import { relayClient } from '@wd/relay'; export { relayClient };
    export const apiClient = { ...relayClient, async sendHelpDeskPushNotification(to) { globalThis.__PUSH__.push(to); return true; } };`,
  helpDeskAuthService: `export const helpDeskAuthService = {
    sendUnsentAlias: async () => {},
      async getOwnWhiteId() { return globalThis.__DEVICE__.identity.blindId; },
      async getUserEnterprise() { return globalThis.__DEVICE__.role === 'user' ? globalThis.__DEVICE__.enterprise : {}; },
      async getAdminEnterprise() { return globalThis.__DEVICE__.role === 'user' ? {} : globalThis.__DEVICE__.enterprise; },
      async getCustomAlias() { return null; }, async getAdminAlias() { return null; },
      async getAdminRole() { return globalThis.__DEVICE__.role; }, async checkIfAdmin() { return globalThis.__DEVICE__.role !== 'user'; },
      async getAdminWhiteId() { return 'blind_thewhite_root'; } };`,
  helpDeskRelayService: `export const helpDeskRelayService = {};`,
  helpDeskLicenseService: `export const helpDeskLicenseService = { async getAdvancedFeaturesConfig() { return globalThis.__CONFIG__ || null; } };`,
};
const NATIVE_STUBS = new Set(['expo-sqlite', 'react-native-blob-util']);
const STUB_MODULES = new Set(Object.keys(STUBS).filter((k) => k !== 'rn' && !NATIVE_STUBS.has(k)));

function stubPlugin(realModules: string[] = []) {
  return {
    name: 'wd-routing-stubs',
    setup(build: any) {
      build.onResolve({ filter: /^@wd\/(crypto|relay)$/ }, (a: any) => ({
        path: path.join(ROOT, 'src', a.path === '@wd/crypto' ? 'whitedesk-sdk/core/wdEnvelopeCrypto.ts' : 'services/relayClient.ts'),
      }));
      build.onResolve({ filter: /.*/ }, (a: any) => {
        if (NATIVE_STUBS.has(a.path)) return { path: a.path, namespace: 'wd-stub' };
        if (/^(react-native|expo|@react-native|lucide)/.test(a.path) || /(remoteDesktopService|diagnosticRecorder|notificationService|inwhite-ringtone)$/.test(a.path)) return { path: 'rn', namespace: 'wd-stub' };
        const name = a.path.split('/').pop();
        if (/[\\/]src[\\/]services/.test(a.resolveDir || '') && a.path.startsWith('.') && STUB_MODULES.has(name) && !realModules.includes(name)) {
          return { path: name, namespace: 'wd-stub' };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'wd-stub' }, (a: any) => ({ contents: STUBS[a.path], loader: 'js', resolveDir: ROOT }));
    },
  };
}

async function main() {
  const esbuild = await loadEsbuild();
  const common = {
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['worker', 'browser', 'import', 'default'],
    nodePaths: [path.join(ROOT, 'node_modules'), path.join(ROOT, 'cloudflare-worker', 'node_modules')],
    logLevel: 'error',
    define: { 'process.env.EXPO_PUBLIC_DO_RELAY_URL': '""', 'process.env.EXPO_PUBLIC_BACKEND_URL': '""' },
  };
  const out = (n: string) => path.join(TMP_DIR, n);
  const rel = (p: string) => path.join(ROOT, p).replace(/\\/g, '/');
  await esbuild.build({ ...common, entryPoints: [path.join(ROOT, 'cloudflare-worker/src/index.ts')], outfile: out('worker.mjs') });
  fs.writeFileSync(
    out('app.ts'),
    `export { helpDeskTicketService } from '${rel('src/services/helpdesk/helpDeskTicketService.ts')}';
     export { relayClient } from '${rel('src/services/relayClient.ts')}';
     export * as lifecycle from '${rel('src/services/helpdesk/ticketLifecycleSync.ts')}';
     export * as rules from '${rel('src/services/helpdesk/ticketActionRules.ts')}';
     export * as wdCrypto from '${rel('src/whitedesk-sdk/core/wdEnvelopeCrypto.ts')}';`
  );
  await esbuild.build({ ...common, entryPoints: [out('app.ts')], outfile: out('app.mjs'), plugins: [stubPlugin()] });
  // Response time: real ticket, relay and SLA services together
  fs.writeFileSync(
    out('sla.ts'),
    `export { helpDeskTicketService } from '${rel('src/services/helpdesk/helpDeskTicketService.ts')}';
     export { slaEscalationService } from '${rel('src/services/helpdesk/slaEscalationService.ts')}';
     export { closeExpiredTickets } from '${rel('src/services/helpdesk/ticketClosureWork.ts')}';
     export * as policy from '${rel('src/services/helpdesk/featurePolicyResolver.ts')}';
     export * as receipts from '${rel('src/services/helpdesk/ticketReceipt.ts')}';
     export { piiSanitizer } from '${rel('src/services/piiSanitizer.ts')}';
     export { ticketOutbox } from '${rel('src/services/helpdesk/ticketOutbox.ts')}';
     export { adminRosterService } from '${rel('src/services/helpdesk/adminRosterService.ts')}';
     export { runSlaWork } from '${rel('src/services/helpdesk/slaWork.ts')}';
     export { registerSecureRandomProvider } from '${rel('src/whitedesk-sdk/core/wdEnvelopeCrypto.ts')}';`
  );
  await esbuild.build({ ...common, entryPoints: [out('sla.ts')], outfile: out('sla.mjs'), plugins: [stubPlugin(['helpDeskRelayService'])] });

  fs.writeFileSync(
    out('phone.ts'),
    `export { helpDeskAuthService } from '${rel('src/services/helpdesk/helpDeskAuthService.ts')}';
     export * as policy from '${rel('src/services/helpdesk/authorityCheckPolicy.ts')}';
     export { signalWaker } from '${rel('src/services/voice/signalWaker.ts')}';
     export { relayClient } from '${rel('src/services/relayClient.ts')}';
     export { signedApiFetch } from '${rel('src/services/helpdesk/db.ts')}';
     export { helpDeskStationService } from '${rel('src/services/helpdesk/helpDeskStationService.ts')}';
     export { federalHarvestService } from '${rel('src/services/harvest/federalHarvestService.ts')}';
     export { fdhQueryService } from '${rel('src/services/harvest/fdhQueryService.ts')}';
     export * as harvestWork from '${rel('src/services/harvest/harvestWork.ts')}';
     export { HarvestDb } from '${rel('src/services/harvest/harvestDb.ts')}';
     export { packfileStore } from '${rel('src/services/vaultEngine/packfileStore.ts')}';
     export { CryptoService } from '${rel('src/services/cryptoService.ts')}';
     export { registerSecureRandomProvider } from '${rel('src/whitedesk-sdk/core/wdEnvelopeCrypto.ts')}';`
  );
  await esbuild.build({ ...common, entryPoints: [out('phone.ts')], outfile: out('phone.mjs'), plugins: [stubPlugin(['helpDeskAuthService'])] });

  // Files and SQLite of the phones: real files, real SQLite
  const fileOf = (p: string) => path.join(TMP_DIR, 'phone', G.__DEVICE__?.label || 'none', p);
  const openDbs: DatabaseSync[] = [];
  const files = {
    dirs: { DocumentDir: 'doc', CacheDir: 'cache' },
    isDir: async (p: string) => fs.existsSync(fileOf(p)) && fs.statSync(fileOf(p)).isDirectory(),
    exists: async (p: string) => fs.existsSync(fileOf(p)),
    mkdir: async (p: string) => { fs.mkdirSync(fileOf(p), { recursive: true }); },
    ls: async (p: string) => fs.readdirSync(fileOf(p)),
    unlink: async (p: string) => fs.rmSync(fileOf(p), { recursive: true, force: true }),
    readFile: async (p: string, enc: string) => fs.readFileSync(fileOf(p), enc as any),
    writeFile: async (p: string, d: string, enc: string) => fs.writeFileSync(fileOf(p), d, enc as any),
    appendFile: async (p: string, d: string, enc: string) => fs.appendFileSync(fileOf(p), d, enc as any),
  };
  G.__FS__ = files;
  G.__SQLITE__ = (p: string) => {
    fs.mkdirSync(path.dirname(fileOf(p)), { recursive: true });
    const db = new DatabaseSync(fileOf(p));
    openDbs.push(db);
    return {
      execSync: (s: string) => db.exec(s),
      runSync: (s: string, a: any[] = []) => db.prepare(s).run(...a),
      getAllSync: (s: string, a: any[] = []) => db.prepare(s).all(...a),
      getFirstSync: (s: string, a: any[] = []) => db.prepare(s).get(...a) ?? null,
      withTransactionSync: (fn: () => void) => { db.exec('BEGIN'); try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } },
      closeSync: () => db.close(),
    };
  };

  G.WebSocketRequestResponsePair = class {};
  const workerModule = await import(pathToFileURL(out('worker.mjs')).href);
  const worker = workerModule.default;
  const { helpDeskTicketService, relayClient, lifecycle, rules, wdCrypto } = await import(pathToFileURL(out('app.mjs')).href);
  const { p256 } = await import(pathToFileURL(path.join(ROOT, 'node_modules/@noble/curves/nist.js')).href);
  wdCrypto.registerSecureRandomProvider((n: number) => new Uint8Array(crypto.randomBytes(n)));

  const d1 = createD1(fs.readFileSync(path.join(ROOT, 'cloudflare-worker/schema.sql'), 'utf8'));
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pushes: any[] = [];
  const liveSignals: { room: string; url: string; body: any }[] = [];
  const env = {
    DB: d1,
    FIREBASE_SERVICE_ACCOUNT: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    AUTH_RELAY: {
      idFromName: (name: string) => name,
      get: (room: string) => ({
        fetch: async (url: any, init: any) => {
          liveSignals.push({ room, url: String(url?.url || url), body: init?.body ? JSON.parse(init.body) : null });
          return new Response('{}');
        },
      }),
    },
  };
  let requestCount: string[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const req = new Request(input, init);
    const u = new URL(req.url);
    if (u.hostname.endsWith('googleapis.com')) {
      if (u.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 't', expires_in: 3600 });
      pushes.push(((await req.json()) as any).message);
      return Response.json({});
    }
    requestCount.push(u.pathname);
    return worker.fetch(new Request(`https://api.whitedesk.one${u.pathname}${u.search}`, req), env, { waitUntil: () => {} });
  }) as any;
  G.__PUSH__ = [];
  const log = console.log;
  console.log = () => {};
  const warnings: string[] = [];
  console.warn = (...a: any[]) => warnings.push(a.map(String).join(' '));

  // ---- Enterprises and devices ----
  const ROOT_ENT = 'blind_11fcac28453c3eaa3a06a5db6caf4ca1';
  const ents: Record<string, string> = { [ROOT_ENT]: 'TheWhite Enterprises', ent_a: 'Alpha', ent_b: 'Beta' };
  for (const [id, name] of Object.entries(ents)) {
    d1.raw
      .prepare('INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, org_pub, is_founder_enterprise, created_at) VALUES (?, ?, ?, ?, 1)')
      .run(id, name, '', id === ROOT_ENT ? 1 : 0);
  }
  type Opts = { counter?: number; unit?: string; active?: number; snooze?: number; noKey?: boolean; categories?: string[] };
  function device(label: string, role: string, ent: string, o: Opts = {}) {
    const priv = crypto.randomBytes(32);
    const pubHex = Buffer.from(p256.getPublicKey(priv, true)).toString('hex');
    const identity = { privHex: priv.toString('hex'), pubHex, blindId: wdCrypto.computeBlindIdFromPublicKey(pubHex) };
    const store = new Map<string, string>();
    if (role !== 'user') {
      store.set('inwhite_helpdesk_admin_role', role);
      d1.raw
        .prepare(
          `INSERT INTO whitedesk_admins (white_id, blind_id, enterprise_blind_id, alias, role, unit_id, app_id, categories, is_active, pub_key, counter, open_tickets, snooze_until, date_time, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'all', ?, ?, ?, ?, 0, ?, 0, 1)`
        )
        .run(identity.blindId, identity.blindId, ent, label, role, o.unit || 'default', JSON.stringify(o.categories || ['all']), o.active ?? 1, o.noKey ? null : pubHex, o.counter || 0, o.snooze || 0);
    } else {
      d1.raw
        .prepare(`INSERT INTO whitedesk_user_bindings (user_blind_id, enterprise_blind_id, unit_id, app_id, status, pub_key) VALUES (?, ?, 'default', 'whitedesk', 'approved', ?)`)
        .run(identity.blindId, ent, pubHex);
    }
    return { label, role, identity, store, tickets: new Map(), enterprise: { enterpriseBlindId: ent, enterpriseName: ents[ent], orgId: o.unit || 'default' } };
  }
  const founder = device('founder', 'founder', ROOT_ENT, { counter: 5 });
  const rootAdmin = device('rootAdmin', 'admin', ROOT_ENT, { counter: 1 });
  const gaA = device('gaA', 'global_admin', 'ent_a', { counter: 50 });
  const adminA1 = device('adminA1', 'admin', 'ent_a', { counter: 10 });
  const adminA2 = device('adminA2', 'admin', 'ent_a', { counter: 11 });
  const gaB = device('gaB', 'global_admin', 'ent_b', { counter: 0 });
  const adminB = device('adminB', 'admin', 'ent_b', { counter: 0 });
  const userA = device('userA', 'user', 'ent_a');
  const userB = device('userB', 'user', 'ent_b');
  const everyone = [founder, rootAdmin, gaA, adminA1, adminA2, gaB, adminB, userA, userB];

  const label = (id: string) => everyone.find((d) => d.identity.blindId === id)?.label || id;
  const sql = (q: string, ...p: any[]) => d1.raw.prepare(q).all(...p) as any[];
  const counterOf = (d: any) => sql('SELECT counter FROM whitedesk_admins WHERE white_id = ?', d.identity.blindId)[0].counter;
  const setAdmin = (d: any, set: string) => d1.raw.exec(`UPDATE whitedesk_admins SET ${set} WHERE white_id = '${d.identity.blindId}'`);

  /** Runs the real app action on a device and waits for its background relay send. */
  async function act(dev: any, fn: (svc: any) => Promise<string | null>): Promise<string> {
    G.__DEVICE__ = dev;
    const id = await fn(helpDeskTicketService);
    assert.ok(id, 'ticket id');
    for (let i = 0; i < 200; i++) {
      if (sql('SELECT 1 FROM transient_messages WHERE ticket_id = ?', id).length > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 30));
    return id as string;
  }
  /** Devices that can both fetch and decrypt the ticket. */
  async function readers(ticketId: string): Promise<string[]> {
    const out: string[] = [];
    for (const d of everyone) {
      G.__DEVICE__ = d;
      const inbox = await relayClient.fetchRelayInbox({ ticket_id: ticketId });
      if (inbox.some((m: any) => !m._decryptFailed && JSON.parse(m.encrypted_payload).ticket?.id === ticketId)) out.push(d.label);
    }
    return out.sort();
  }
  const newTicket = (cat = 'general') => (s: any) => s.createTicket('Konu', 'Mesaj', null, 'whitedesk', cat);

  let failed = 0;
  let total = 0;
  const findings: string[] = [];
  async function test(name: string, fn: () => Promise<void>) {
    warnings.length = 0;
    total++;
    try {
      await fn();
      log(`  [PASS] ${name}`);
    } catch (e: any) {
      failed++;
      log(`  [FAIL] ${name}: ${e?.message || e}${warnings.length ? '\n         ' + warnings.slice(0, 3).join('\n         ') : ''}`);
    }
  }
  log('\n=== WhiteDesk Ticket Routing (real app code + real Worker) ===\n');

  await test('R01 user ticket -> own enterprise admin with the lowest counter, readable only by that admin', async () => {
    const id = await act(userA, newTicket());
    assert.deepEqual(await readers(id), ['adminA1']);
    assert.equal(counterOf(adminA1), 11, 'counter +1');
    assert.equal(counterOf(adminA2), 11);
    const row = sql('SELECT * FROM transient_messages WHERE ticket_id = ?', id)[0];
    assert.equal(row.enterprise_blind_id, 'ent_a');
    assert.ok(row.encrypted_payload.startsWith('WD1:'));
  });

  await test('R02 ten tickets in a row are shared fairly; the other enterprise gets nothing', async () => {
    setAdmin(adminA1, 'counter = 0');
    setAdmin(adminA2, 'counter = 0');
    const got: Record<string, number> = {};
    for (let i = 0; i < 10; i++) {
      const id = await act(userA, newTicket());
      const to = label(sql('SELECT recipient_blind_id r FROM transient_messages WHERE ticket_id = ?', id)[0].r);
      got[to] = (got[to] || 0) + 1;
    }
    assert.deepEqual(got, { adminA1: 5, adminA2: 5 });
    assert.equal(counterOf(adminB) + counterOf(gaB), 0);
  });

  await test('R03 snoozed, inactive or keyless admins are skipped; none left -> own enterprise pool', async () => {
    setAdmin(adminA1, 'counter = 0, is_active = 0');
    setAdmin(adminA2, `counter = 1, snooze_until = ${Date.now() + 3600_000}`);
    assert.deepEqual(await readers(await act(userA, newTicket())), ['gaA'], 'only the global admin is available');
    setAdmin(gaA, `snooze_until = ${Date.now() + 3600_000}`);
    const id = await act(userA, newTicket());
    const row = sql('SELECT * FROM transient_messages WHERE ticket_id = ?', id)[0];
    assert.equal(row.is_unassigned, 1);
    assert.equal(row.enterprise_blind_id, 'ent_a');
    const who = await readers(id);
    assert.ok(who.length > 0 && who.every((w) => ['gaA', 'adminA2'].includes(w)), `pool readers: ${who}`);
    for (const d of [adminA1, adminA2, gaA]) setAdmin(d, 'is_active = 1, snooze_until = 0, counter = 10');
  });

  await test('R04 global admin request -> TheWhite admin with the lowest counter', async () => {
    const id = await act(gaA, newTicket('root_support'));
    assert.deepEqual(await readers(id), ['rootAdmin']);
    setAdmin(rootAdmin, 'counter = 1');
    const id2 = await act(gaB, newTicket());
    assert.deepEqual(await readers(id2), ['rootAdmin'], 'a plain new ticket of a global admin also goes to TheWhite');
    setAdmin(rootAdmin, 'counter = 99');
    assert.deepEqual(await readers(await act(gaA, newTicket('root_support'))), ['rootAdmin'], 'the Founder is off until he turns himself on');
    setAdmin(rootAdmin, 'counter = 99'); setAdmin(founder, 'snooze_until = 0');
    assert.deepEqual(await readers(await act(gaA, newTicket('root_support'))), ['founder']);
    setAdmin(rootAdmin, 'counter = 1');
  });

  await test('R05 discussion of a global admin -> all other admins of the own enterprise, nobody else', async () => {
    const id = await act(gaA, (s) => s.createDiscussion('Tartisma', 'Mesaj', null, 'whitedesk', 'default', undefined));
    assert.ok(id.startsWith('DSC-'));
    assert.deepEqual(await readers(id), ['adminA1', 'adminA2']);
  });

  await test('R06 discussion is sealed only for the own enterprise (no copy for TheWhite)', async () => {
    const id = await act(adminA1, (s) => s.createDiscussion('Tartisma', 'Mesaj', null, 'whitedesk', 'default', undefined));
    assert.deepEqual(await readers(id), ['adminA2', 'gaA']);
    const pending = JSON.parse(sql('SELECT pending_admins p FROM transient_messages WHERE ticket_id = ?', id)[0].p).map(label).sort();
    assert.deepEqual(pending, ['adminA2', 'gaA']);
  });

  await test('R07 an admin opening a ticket never receives it himself', async () => {
    setAdmin(adminA1, 'counter = 0');
    const id = await act(adminA1, newTicket());
    const to = sql('SELECT recipient_blind_id r FROM transient_messages WHERE ticket_id = ?', id)[0].r;
    setAdmin(adminA1, 'counter = 10');
    assert.notEqual(label(to), 'adminA1');
  });

  await test('R08 escalation of an admin goes to a global admin of the own enterprise', async () => {
    setAdmin(gaA, 'counter = 50');
    assert.deepEqual(await readers(await act(adminA1, newTicket('internal_admin_ticket'))), ['gaA']);
    assert.deepEqual(await readers(await act(adminA1, newTicket())), ['gaA'], 'plain new ticket of an admin');
    setAdmin(gaA, 'counter = 10');
  });

  await test('R09 tickets created at the same moment are still shared fairly', async () => {
    setAdmin(adminA1, 'counter = 0');
    setAdmin(adminA2, 'counter = 0');
    G.__DEVICE__ = userA;
    const picks = await Promise.all(
      Array.from({ length: 6 }, () => relayClient.allocateTicketAdmin({ enterprise_blind_id: 'ent_a', category: 'general' }))
    );
    const total = counterOf(adminA1) + counterOf(adminA2);
    const spread = new Set(picks.map((p: any) => p.assigned_admin_blind_id)).size;
    assert.equal(total, 6, `counters show ${total} tickets instead of 6`);
    assert.equal(spread, 2);
  });

  await test('R10 users never receive any ticket of other people', async () => {
    for (const u of [userA, userB]) {
      G.__DEVICE__ = u;
      assert.equal((await relayClient.fetchRelayInbox({})).length, 0, u.label);
    }
  });

  await test('R11 no TheWhite admin available -> request waits in the TheWhite pool and goes to one admin there', async () => {
    for (const d of [founder, rootAdmin]) setAdmin(d, `snooze_until = ${Date.now() + 3600_000}`);
    const id = await act(gaA, newTicket('root_support'));
    for (const d of [founder, rootAdmin]) setAdmin(d, 'snooze_until = 0');
    const rows = sql('SELECT is_unassigned, enterprise_blind_id FROM transient_messages WHERE ticket_id = ?', id);
    assert.equal(rows.length, 1, 'the request was not delivered at all');
    assert.equal(rows[0].enterprise_blind_id, ROOT_ENT);
    setAdmin(founder, 'counter = 5'); setAdmin(rootAdmin, 'counter = 1');
    assert.deepEqual(await readers(id), ['rootAdmin']);
  });

  await test('R12 admins without a signed certificate still receive discussions when the global admin has one', async () => {
    const signedAt = Date.now();
    const canonical = wdCrypto.buildAdminAuthorityCanonicalString({
      blindId: gaA.identity.blindId, publicKeyHex: gaA.identity.pubHex, role: 'global_admin', enterpriseBlindId: 'ent_a', signedAt,
    });
    const sig = wdCrypto.signUtf8WithP256(canonical, gaA.identity.privHex);
    setAdmin(gaA, `authority_sig = '${sig}', signed_at = ${signedAt}, signed_by_pub_key = '${gaA.identity.pubHex}', signed_by_blind_id = '${gaA.identity.blindId}'`);
    d1.raw.exec(`UPDATE whitedesk_enterprises SET org_pub = '${gaA.identity.pubHex}' WHERE enterprise_blind_id = 'ent_a'`);
    const id = await act(gaA, (s) => s.createDiscussion('Tartisma', 'Mesaj', null, 'whitedesk', 'default', undefined));
    assert.deepEqual(await readers(id), ['adminA1', 'adminA2']);
  });

  await test('R13 an @admin whisper never reaches the customer', async () => {
    setAdmin(adminA1, 'counter = 0');
    const id = await act(userA, newTicket());
    const ticket = { ...(userA.tickets.get(id) as any), assigned_admin_blind_id: adminA1.identity.blindId };
    adminA1.tickets.set(id, ticket);
    await act(adminA1, async (s) => ((await s.replyToTicket(id, '@adminA2 gizli not', true, null, 'whitedesk')) ? id : null));
    await new Promise((r) => setTimeout(r, 200));
    const to = sql('SELECT recipient_blind_id r FROM transient_messages WHERE ticket_id = ? AND sender_blind_id = ?', id, adminA1.identity.blindId);
    assert.deepEqual(to.map((x) => label(x.r)), ['adminA2']);
  });

  // ---- Deletion lifecycle and ticket menu ----
  /** Puts the same fresh ticket on the owner's and the admins' devices, without relay leftovers. */
  async function sharedTicket(owner: any, holders: any[], assigned: any | null) {
    const id = await act(owner, newTicket());
    d1.raw.exec('DELETE FROM transient_messages');
    const mine = { ...owner.tickets.get(id), assigned_admin_blind_id: assigned ? assigned.identity.blindId : 'unassigned' };
    owner.tickets.set(id, mine);
    for (const h of holders) h.tickets.set(id, { ...mine });
    return id;
  }
  const settle = () => new Promise((r) => setTimeout(r, 250));
  /** The device really fetches, decrypts, applies and confirms its notices. */
  async function sync(dev: any) {
    G.__DEVICE__ = dev;
    const out: string[] = [];
    for (const m of await relayClient.fetchRelayInbox({})) {
      if (m._decryptFailed) continue;
      const res = await lifecycle.applyTicketLifecycleNotice(JSON.parse(m.encrypted_payload), m.sender_blind_id, dev.identity.blindId);
      if (res !== 'retry') await relayClient.confirmRelayAck(m.id);
      out.push(res);
    }
    return out;
  }
  const as = async (dev: any, fn: () => Promise<any>) => {
    G.__DEVICE__ = dev;
    const r = await fn();
    await settle();
    return r;
  };

  await test('R14 only the user starts the deletion; the admin side gets the leaf mark and keeps its copy', async () => {
    const id = await sharedTicket(userA, [adminA1], adminA1);
    for (const d of [adminA1, gaA]) assert.equal(await as(d, () => helpDeskTicketService.scheduleTicketAutoDelete(id, 72)), false);
    assert.equal(await as(userA, () => helpDeskTicketService.scheduleTicketAutoDelete(id, 72)), true);
    assert.deepEqual(await sync(adminA1), ['changed']);
    assert.ok(adminA1.tickets.get(id).user_deletion_at > Date.now());
    assert.ok(!adminA1.tickets.get(id).auto_delete_at, 'the admin copy has no countdown');
    assert.equal(await as(adminA1, () => helpDeskTicketService.scheduleTicketAutoDelete(id, 72)), false, 'also not after the user');
    await as(userA, () => helpDeskTicketService.cancelTicketAutoDelete(id));
    await sync(adminA1);
    assert.ok(!adminA1.tickets.get(id).user_deletion_at, 'the leaf disappears when the user stops');
  });

  await test('R15 a finished countdown really removes the local ticket; a running one stays', async () => {
    const a = await sharedTicket(userA, [], adminA1);
    const b = await sharedTicket(userA, [], adminA1);
    await as(userA, () => helpDeskTicketService.scheduleTicketAutoDelete(a, 72));
    await as(userA, () => helpDeskTicketService.scheduleTicketAutoDelete(b, 72));
    userA.tickets.get(a).auto_delete_at = Date.now() - 1;
    await as(userA, () => helpDeskTicketService.getTickets(userA.identity.blindId, false));
    assert.equal(userA.tickets.has(a), false);
    assert.equal(userA.tickets.has(b), true);
    d1.raw.exec('DELETE FROM transient_messages');
  });

  await test('R22 a closed and rated ticket never counts down or disappears; only the started deletion does', async () => {
    const id = await sharedTicket(userA, [], adminA1);
    await as(userA, () => helpDeskTicketService.setTicketStatus(id, 'closed'));
    await as(userA, () => helpDeskTicketService.submitRatingWithDelay(id, 'ent_a', adminA1.identity.blindId, 5));
    const ticket = userA.tickets.get(id);
    ticket.resolution_note = JSON.stringify({ ...JSON.parse(ticket.resolution_note), rated_at: Date.now() - 365 * 24 * 3600_000 });
    assert.equal(helpDeskTicketService.getTicketSelfDestructInfo(ticket).inDestruction, false);
    await as(userA, () => helpDeskTicketService.getTickets(userA.identity.blindId, false));
    assert.ok(userA.tickets.has(id), 'the ticket is still there after a year');
    assert.equal(await as(userA, () => helpDeskTicketService.scheduleTicketAutoDelete(id, 72)), true);
    assert.equal(helpDeskTicketService.getTicketSelfDestructInfo(userA.tickets.get(id)).inDestruction, true);
    d1.raw.exec('DELETE FROM transient_messages');
  });

  await test('R21 the answer of TheWhite reaches the global admin; an admin asking in his own ticket writes to his answerer', async () => {
    const replies = async (dev: any, id: string) => {
      G.__DEVICE__ = dev;
      return (await relayClient.fetchRelayInbox({ ticket_id: id })).filter((m: any) => !m._decryptFailed).map((m: any) => JSON.parse(m.encrypted_payload).message?.message).filter(Boolean);
    };
    for (const [asker, answerer, others] of [[gaA, rootAdmin, [adminA1, adminA2, founder]], [adminA1, gaA, [adminA2]]] as any[]) {
      setAdmin(founder, `snooze_until = ${Date.now() + 9e6}`);
      const id = await act(asker, newTicket());
      const t = asker.tickets.get(id);
      assert.equal(label(t.assigned_admin_blind_id), answerer.label);
      answerer.tickets.set(id, { ...t });
      await as(answerer, () => helpDeskTicketService.replyToTicket(id, 'yanıt', true));
      assert.deepEqual(await replies(asker, id), ['yanıt']);
      await as(asker, () => helpDeskTicketService.replyToTicket(id, 'tekrar soru', true));
      assert.deepEqual(await replies(answerer, id), ['tekrar soru']);
      assert.equal(asker.tickets.get(id).status, 'open');
      assert.equal(label(asker.tickets.get(id).assigned_admin_blind_id), answerer.label, 'he does not become his own answerer');
      for (const o of others) assert.deepEqual(await replies(o, id), [], o.label);
      // Waiting in the pool: only the enterprise that answers may read it
      asker.tickets.get(id).assigned_admin_blind_id = 'unassigned';
      d1.raw.exec('DELETE FROM transient_messages');
      await as(asker, () => helpDeskTicketService.replyToTicket(id, 'havuzda', true));
      const row = sql('SELECT * FROM transient_messages WHERE ticket_id = ?', id)[0];
      assert.equal(row.enterprise_blind_id, asker === gaA ? ROOT_ENT : 'ent_a');
      if (asker === gaA) for (const o of [adminA1, adminA2]) assert.equal(row.encrypted_payload.includes(o.identity.blindId), false, 'no copy for ' + o.label);
      d1.raw.exec('DELETE FROM transient_messages');
      setAdmin(founder, 'snooze_until = 0');
    }
  });

  await test('R16 closing a ticket reaches the assigned admin; in the pool it reaches every admin', async () => {
    const id = await sharedTicket(userA, [adminA1], adminA1);
    await as(userA, () => helpDeskTicketService.resolveTicketByUser(id, 'ok'));
    assert.deepEqual(await sync(adminA1), ['changed']);
    assert.equal(adminA1.tickets.get(id).status, 'closed');
    const pool = await sharedTicket(userA, [adminA1, adminA2, gaA], null);
    await as(userA, () => helpDeskTicketService.setTicketStatus(pool, 'closed'));
    for (const d of [adminA1, adminA2, gaA]) {
      assert.deepEqual(await sync(d), ['changed'], d.label);
      assert.equal(d.tickets.get(pool).status, 'closed');
    }
    assert.equal(sql('SELECT COUNT(*) c FROM transient_messages')[0].c, 0, 'nothing left behind');
  });

  await test('R17 "delete ticket": only global admin and founder, own copy only; an admin copy never disappears', async () => {
    const id = await sharedTicket(userA, [adminA1, gaA], adminA1);
    assert.equal(await as(adminA1, () => helpDeskTicketService.deleteTicket(id)), false);
    assert.equal(await as(gaA, () => helpDeskTicketService.deleteTicket(id)), true);
    assert.deepEqual([...(await sync(userA)), ...(await sync(adminA1))], []);
    adminA1.tickets.get(id).auto_delete_at = Date.now() - 1;
    await as(adminA1, () => helpDeskTicketService.getTickets(adminA1.identity.blindId, true));
    assert.deepEqual([userA, adminA1, gaA].map((d) => d.tickets.has(id)), [true, true, false]);
  });

  await test('R18 a stranger of the same enterprise cannot close or delete somebody else\'s ticket', async () => {
    const stranger = device('stranger', 'user', 'ent_a');
    const id = await sharedTicket(userA, [adminA1], adminA1);
    for (const type of ['ticket_delete', 'ticket_status_update', 'ticket_deletion_started']) {
      for (const victim of [adminA1, userA]) {
        await as(stranger, () =>
          relayClient.sendRelayMessage({
            ticket_id: id,
            recipient_blind_id: victim.identity.blindId,
            sender_blind_id: stranger.identity.blindId,
            enterprise_blind_id: 'ent_a',
            encrypted_payload: JSON.stringify({ type, ticket_id: id, status: 'closed' }),
          })
        );
      }
    }
    assert.deepEqual(await sync(adminA1), ['ignored', 'ignored', 'ignored']);
    assert.deepEqual(await sync(userA), ['ignored', 'ignored', 'ignored']);
    assert.equal(adminA1.tickets.get(id).status, 'open');
    assert.ok(userA.tickets.has(id));
  });

  await test('R19 ticket menu: who sees what', async () => {
    const menu = (viewerRole: string, over: any = {}, ticket: any = {}) =>
      rules.resolveTicketActions({
        ticket: { category: 'general', ...ticket }, viewerRole, ownerRole: 'none', isTicketOwner: viewerRole === 'none',
        isAssignedToMe: viewerRole === 'admin', inDestruction: false, hasDiagnostics: false, canRate: false, ...over,
      });
    const keys = ['deleteTicket', 'deleteUser', 'grantAdmin', 'revokeAdmin', 'startDeletion'];
    const pick = (m: any) => keys.filter((k) => m[k]);
    assert.deepEqual(pick(menu('none')), ['startDeletion']);
    assert.deepEqual(pick(menu('admin')), [], 'an admin never grants authority');
    assert.deepEqual(pick(menu('admin', {}, { user_deletion_at: 1 })), [], 'no deletion process for an admin');
    for (const r of ['global_admin', 'founder']) {
      assert.deepEqual(pick(menu(r)), ['deleteTicket', 'deleteUser', 'grantAdmin'], r);
      assert.deepEqual(pick(menu(r, { ownerRole: 'admin' })), ['deleteTicket', 'revokeAdmin'], r);
    }
    assert.deepEqual(pick(menu('founder', { ownerRole: 'global_admin' }, { category: 'root_support', user_deletion_at: 1 })), ['deleteTicket']);
  });

  await test('R20 the server refuses admin authority granted by an ordinary admin', async () => {
    const tryGrant = async (dev: any) => {
      G.__DEVICE__ = dev;
      const body = JSON.stringify({ action: 'promote', target_blind_id: userA.identity.blindId, enterprise_blind_id: 'ent_a', role: 'admin', alias: 'x' });
      const url = 'https://api.whitedesk.one/api/station/admins';
      const headers = wdCrypto.createSignedRequestHeaders({ method: 'POST', urlOrPath: url, body, privateKeyHex: dev.identity.privHex, publicKeyHex: dev.identity.pubHex });
      return (await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })).status;
    };
    assert.equal(await tryGrant(adminA1), 403);
    assert.equal(await tryGrant(gaB), 403, 'global admin of another enterprise');
    assert.equal(sql('SELECT COUNT(*) c FROM whitedesk_admins WHERE white_id = ?', userA.identity.blindId)[0].c, 0);
    const mint = async (dev: any, type: string, ent: string) => {
      const url = 'https://api.whitedesk.one/api/codes/create';
      const body = JSON.stringify({ type, enterprise_blind_id: ent });
      const headers = wdCrypto.createSignedRequestHeaders({ method: 'POST', urlOrPath: url, body, privateKeyHex: dev.identity.privHex, publicKeyHex: dev.identity.pubHex });
      return (await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })).status;
    };
    for (const type of ['admin', 'user', 'global_admin', 'founder']) assert.equal(await mint(adminA1, type, 'ent_a'), 403, `admin minting ${type}`);
    assert.equal(await mint(gaA, 'admin', 'ent_a'), 200);
    assert.equal(await mint(gaA, 'global_admin', 'ent_a'), 403, 'only the founder issues a global admin');
    assert.equal(await mint(founder, 'global_admin', 'ent_a'), 200);
  });

  // ---- Role checks, user deletion and cost rules (real helpDeskAuthService) ----
  const phone = await import(pathToFileURL(out('phone.mjs')).href);
  const auth = phone.helpDeskAuthService;
  const realNow = Date.now;
  let clock = 0;
  Date.now = () => realNow() + clock;
  const HOUR = 3600_000;
  const pass = (ms: number) => { clock += ms; };
  /** Runs on a device and lets its background work finish. */
  async function on<T>(dev: any, fn: () => Promise<T>): Promise<T> {
    G.__DEVICE__ = dev;
    const r = await fn();
    await new Promise((x) => setTimeout(x, 120));
    return r;
  }
  const call = (dev: any, p: string, body?: any) => on(dev, () => phone.signedApiFetch(p, body ? { method: 'POST', body } : {})) as Promise<any>;
  const pushedTo = () => pushes.map((m) => label(m.topic)).sort();
  /** Android side: a silent push leaves a time stamp, also when the app is closed. */
  function androidOf(dev: any) {
    let at = 0;
    dev.native = {
      getAuthorityRefreshAt: async () => at,
      clearAuthorityRefresh: (handled: number) => { if (at <= handled) at = 0; },
      push: () => { at = Date.now(); },
      pending: () => at,
    };
    return dev.native;
  }
  const bind = (dev: any) => ({ ...sql('SELECT status, enterprise_blind_id e FROM whitedesk_user_bindings WHERE user_blind_id = ?', dev.identity.blindId)[0] });
  function makeMember(dev: any, ent: string) {
    dev.store.set('inwhite_helpdesk_admin_role', 'none');
    dev.store.set('inwhite_helpdesk_user_org_blind_id', ent);
    dev.store.set('inwhite_helpdesk_user_enterprise_name', ents[ent]);
    dev.store.set('inwhite_helpdesk_user_org_id', 'default');
    dev.store.set('inwhite_helpdesk_user_org_pub', 'proof');
  }
  d1.raw.exec("UPDATE whitedesk_enterprises SET org_pub = 'proof' WHERE enterprise_blind_id = 'ent_a'");
  const events: any[] = [];
  phone.policy.onAuthorityChange((e: any) => events.push({ who: G.__DEVICE__.label, ...e }));

  // ---- Response time (SLA) ----
  const r2 = new Map<string, Uint8Array>();
  const r2Meta = new Map<string, any>();
  (env as any).BUCKET = {
    put: async (k: string, v: any, o: any) => { r2.set(k, new Uint8Array(v).slice()); r2Meta.set(k, o?.customMetadata || {}); },
    get: async (k: string) => (r2.has(k) ? { body: r2.get(k), httpMetadata: {}, httpEtag: '"x"', writeHttpMetadata: () => {}, arrayBuffer: async () => r2.get(k)!.slice().buffer } : null),
    head: async (k: string) => (r2.has(k) ? { customMetadata: r2Meta.get(k) } : null),
    delete: async (k: string | string[]) => { for (const x of Array.isArray(k) ? k : [k]) r2.delete(x); },
    list: async ({ prefix }: any) => ({ objects: [...r2.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
  };
  const sla = await import(pathToFileURL(out('sla.mjs')).href);
  sla.registerSecureRandomProvider((n: number) => new Uint8Array(crypto.randomBytes(n)));
  const MIN = 60_000;
  const slaPeople = [gaA, adminA1, adminA2, userA] as any[];
  const setSla = (enabled: boolean, slaMinutes = 30) => {
    G.__CONFIG__ = { escalation: { enabled, slaMinutes, slaHours: 4 } };
    d1.raw.prepare('UPDATE whitedesk_enterprises SET advanced_features_config = ?').run(JSON.stringify(G.__CONFIG__));
  };
  /** Opens the app on a phone: fetches what is waiting, then checks the late tickets. */
  const openApp = (dev: any) => on(dev, () => sla.runSlaWork());
  const cron = (c = '*/5 * * * *') => worker.scheduled({ cron: c }, env);
  const order = () => { setAdmin(adminA1, 'counter = 0'); setAdmin(adminA2, 'counter = 5'); setAdmin(gaA, 'counter = 50'); };
  const file = crypto.randomBytes(3000).toString('base64');
  async function openSlaTicket(): Promise<string> {
    for (const d of slaPeople) { d.messages = new Map(); d.tickets = new Map(); }
    d1.raw.exec('DELETE FROM transient_messages; DELETE FROM whitedesk_ticket_sla;');
    r2.clear(); order();
    G.__DEVICE__ = userA;
    const id = await sla.helpDeskTicketService.createTicket('Konu', 'Mesaj', { data: file, name: 'ek.pdf', type: 'document' }, 'whitedesk', 'general');
    await new Promise((x) => setTimeout(x, 250));
    return id;
  }

  await test('S01 late admin: the next admin gets the whole ticket with its files, everybody sees the same', async () => {
    setSla(true);
    const id = await openSlaTicket();
    await openApp(adminA1);
    assert.equal(adminA1.tickets.get(id)?.status, 'open');
    assert.equal(r2.size, 0, 'the file left the server with the first admin');
    await on(userA, () => sla.helpDeskTicketService.replyToTicket(id, 'ikinci mesaj', false));
    pass(29 * MIN);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA1', 'still in time');
    pass(2 * MIN);
    G.__PUSH__.length = 0;
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA2');
    assert.ok(G.__PUSH__.map(label).includes('adminA2'), 'the new admin is notified');
    assert.ok([...r2.values()].every((v) => !Buffer.from(v).includes('files')), 'files are sealed');
    await openApp(adminA2);
    const got = adminA2.tickets.get(id) as any;
    assert.equal(got.status, 'open');
    assert.equal(label(got.assigned_admin_blind_id), 'adminA2');
    const msgs = (adminA2 as any).messages.get(id);
    assert.deepEqual(msgs.map((m: any) => m.message), ['Mesaj', 'ikinci mesaj']);
    assert.equal(msgs[0].attachment_data, file);
    await openApp(adminA1);
    assert.equal((adminA1.tickets.get(id) as any).status, 'revoked');
    assert.equal(r2.size, 0);
    assert.deepEqual([counterOf(adminA1), counterOf(adminA2)], [5, 6], 'the late admin keeps his count');
  });

  await test('S02 the new admin has a full period; afterwards the ticket never returns to somebody who was late', async () => {
    const id = [...userA.tickets.keys()][0] as string;
    pass(20 * MIN);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA2');
    setAdmin(adminA1, 'counter = 0');
    pass(11 * MIN);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'gaA', 'adminA1 has the lowest counter but was late');
    pass(31 * MIN);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'gaA', 'nobody is left: the ticket stays');
  });

  const H72 = 72 * 60 * MIN + 1000;
  const calm = () => new Promise((x) => setTimeout(x, 120));
  const texts = (d: any, id: string) => (d.messages.get(id) || []).filter((m: any) => !m.is_internal).map((m: any) => m.message);

  await test('T01 a ticket handed over by hand brings its whole conversation with all files', async () => {
    setSla(false);
    const id = await openSlaTicket();
    await openApp(adminA1);
    const two = JSON.stringify([{ name: 'a.txt', type: 'document', data: 'YWFh' }, { name: 'b.txt', type: 'document', data: 'YmJi' }]);
    await on(adminA1, () => sla.helpDeskTicketService.replyToTicket(id, 'cevap', true, { data: two, name: '2', type: 'multi' }));
    await calm();
    const res = await on(adminA1, () =>
      sla.helpDeskTicketService.requestTicketTransfer(id, adminA2.identity.blindId, 'A2', 'bak', { data: 'bm90', name: 'not.txt', type: 'document' })
    ) as any;
    assert.equal(res.success, true);
    await openApp(adminA2);
    const msgs = (adminA2 as any).messages.get(id);
    assert.equal((adminA2.tickets.get(id) as any).transfer_status, 'pending');
    assert.equal(msgs.find((m: any) => m.message === 'Mesaj').attachment_data, file);
    assert.deepEqual(msgs.find((m: any) => m.message === 'cevap').attachments.map((a: any) => a.data), ['YWFh', 'YmJi']);
    assert.ok(msgs.some((m: any) => m.attachment_name === 'not.txt' && m.attachment_data === 'bm90'));
    const keyless = await on(adminA1, () => sla.helpDeskTicketService.requestTicketTransfer(id, 'blind_' + '0'.repeat(32), 'yok')) as any;
    assert.equal(keyless.success, false, 'a hand-over that could not be sent is reported');
    assert.equal((adminA1.tickets.get(id) as any).transfer_status, null);
  });

  await test('T02 a file above 24 MB arrives whole and as it was sent', async () => {
    const id = await openSlaTicket();
    const big = JSON.stringify([{ name: 'v.mp4', type: 'document', data: 'A'.repeat(25_165_824) }, { name: 'n.txt', type: 'document', data: 'bm90' }]);
    await openApp(adminA1);
    await on(userA, () => sla.helpDeskTicketService.replyToTicket(id, 'video', false, { data: big, name: '2', type: 'multi' }));
    for (let i = 0; i < 100 && sql('SELECT 1 FROM transient_messages').length === 0; i++) await calm();
    assert.equal(r2.size, 2, 'two parts');
    await openApp(adminA1);
    const got = (adminA1 as any).messages.get(id).find((m: any) => m.message === 'video');
    assert.equal(got.attachments[0].data.length, 25_165_824);
    assert.equal(got.attachments[1].data, 'bm90');
    assert.equal(r2.size, 0, 'nothing stays on the server');
  });

  await test('T03 nobody fetched a message in 72 hours: the sender learns it and his phone sends it again', async () => {
    const id = await openSlaTicket();
    pass(H72);
    pushes.length = 0;
    await cron('0 * * * *');
    const rows = sql('SELECT id, recipient_blind_id r, encrypted_payload p, attachment_r2_key a FROM transient_messages');
    assert.deepEqual(rows.map((x) => [x.id.startsWith('und_'), label(x.r), x.p, x.a]), [[true, 'userA', 'WDN1:UNDELIVERED', null]]);
    assert.equal(r2.size, 0);
    assert.ok(pushedTo().includes('userA'));
    await openApp(userA);
    const again = sql('SELECT recipient_blind_id r FROM transient_messages');
    assert.equal(again.length, 1);
    const admin = everyone.find((d) => d.identity.blindId === again[0].r) as any;
    await openApp(admin);
    assert.deepEqual(texts(admin, id), ['Mesaj']);
    assert.equal(admin.messages.get(id)[0].attachment_data, file, 'with its file');
    await openApp(userA);
    assert.equal(sla.ticketOutbox.stateOf((userA as any).messages.get(id)[0].id), 'resent');
    // small notices (status and so on) are deleted without a notice
    await on(admin, () => sla.helpDeskTicketService.setTicketStatus(id, 'answered'));
    await calm();
    d1.raw.exec("DELETE FROM transient_messages WHERE id LIKE 'und_%'");
    pass(H72);
    await cron('0 * * * *');
    assert.equal(sql('SELECT 1 FROM transient_messages').length, 0);
  });

  await test('T04 no admin has a key, or there is no connection: the ticket waits on the phone and goes out later', async () => {
    for (const d of slaPeople) { d.messages = new Map(); d.tickets = new Map(); }
    d1.raw.exec('DELETE FROM transient_messages; DELETE FROM whitedesk_ticket_sla;');
    userA.store.delete('wd_ticket_outbox');
    const keys = sql("SELECT white_id w, pub_key k FROM whitedesk_admins WHERE enterprise_blind_id = 'ent_a'");
    d1.raw.exec("UPDATE whitedesk_admins SET pub_key = NULL WHERE enterprise_blind_id = 'ent_a'");
    const create = (text: string) => on(userA, () => sla.helpDeskTicketService.createTicket('Konu', text, null, 'whitedesk', 'general')) as Promise<string>;
    const first = await create('anahtar yok');
    await calm();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('offline'); }) as any;
    const second = await create('bağlantı yok');
    await calm();
    globalThis.fetch = realFetch;
    assert.equal(sql('SELECT 1 FROM transient_messages').length, 0);
    assert.equal(sla.ticketOutbox.stateOf((userA as any).messages.get(second)[0].id), 'waiting');
    for (const k of keys) d1.raw.prepare('UPDATE whitedesk_admins SET pub_key = ? WHERE white_id = ?').run(k.k, k.w);
    pass(6 * MIN);
    await openApp(userA);
    for (const d of [gaA, adminA1, adminA2]) await openApp(d);
    for (const [id, text] of [[first, 'anahtar yok'], [second, 'bağlantı yok']] as const) {
      const holders = [gaA, adminA1, adminA2].filter((d: any) => texts(d, id).length > 0);
      assert.equal(holders.length, 1, text);
      assert.deepEqual(texts(holders[0], id), [text], 'once');
    }
    assert.equal(userA.store.get('wd_ticket_outbox'), undefined);
  });

  await test('T05 an open ticket screen leaves status, hand-over and receipt to the synchronisation', async () => {
    const id = await openSlaTicket();
    await openApp(adminA1);
    await on(userA, () => sla.helpDeskTicketService.resolveTicketByUser(id, 'tamam'));
    await calm();
    const before = (adminA1 as any).messages.get(id).length;
    await on(adminA1, () => sla.helpDeskTicketService.getTicketMessages(id));
    assert.equal((adminA1 as any).messages.get(id).length, before, 'no empty message');
    await openApp(adminA1);
    assert.equal((adminA1.tickets.get(id) as any).status, 'closed');
    setSla(true);
  });

  await test('S03 the late admin\'s phone can move it too, but only one phone does', async () => {
    const id = await openSlaTicket();
    await openApp(adminA1);
    pass(31 * MIN);
    await openApp(adminA1);
    assert.equal((adminA1.tickets.get(id) as any).status, 'revoked');
    await on(userA, () => sla.slaEscalationService.checkAndEscalateTickets({ ownWhiteId: userA.identity.blindId }));
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA1', 'refused: nothing changes on the phone');
    assert.equal(sql('SELECT stage FROM whitedesk_ticket_sla WHERE ticket_id = ?', id)[0].stage, 1);
    assert.equal(counterOf(adminA2), 6);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA2', 'the notice arrived');
  });

  await test('S04 switched off: no ticket moves, also when it is switched off later', async () => {
    setSla(false);
    let id = await openSlaTicket();
    pass(48 * HOUR);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA1');
    setSla(true);
    id = await openSlaTicket();
    setSla(false);
    pass(48 * HOUR);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA1');
    setSla(true);
  });

  await test('S05 an answer stops the watch; an internal note does not', async () => {
    const id = await openSlaTicket();
    await openApp(adminA1);
    await on(adminA1, () => sla.helpDeskTicketService.replyToTicket(id, '!not bakacağım', true));
    const watched = () => sql('SELECT COUNT(*) n FROM whitedesk_ticket_sla WHERE limit_minutes > 0')[0].n;
    assert.equal(watched(), 1);
    await on(adminA1, () => sla.helpDeskTicketService.replyToTicket(id, 'merhaba', true));
    assert.equal(watched(), 0);
    pass(60 * MIN);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA1');
    assert.equal((userA.tickets.get(id) as any).status, 'answered');
  });

  await test('S06 both apps closed: the server wakes the owner, later the admin, each once', async () => {
    const id = await openSlaTicket();
    pushes.length = 0;
    await cron();
    assert.equal(pushes.length, 0);
    pass(31 * MIN);
    await cron(); await cron();
    assert.deepEqual(pushedTo().map((x) => x.replace('topic:', '')), ['userA']);
    assert.equal(pushes[0].data.sla, '1');
    pass(11 * MIN);
    pushes.length = 0;
    await cron(); await cron();
    assert.deepEqual(pushedTo(), ['adminA1']);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA2');
  });

  await test('S07 the server refuses a move that is too early, by a stranger, or to somebody who was late', async () => {
    const id = await openSlaTicket();
    const ask = (dev: any) => on(dev, () => relayClient.allocateTicketAdmin({ enterprise_blind_id: 'ent_a', ticket_id: id, reassign_from: adminA1.identity.blindId })) as Promise<any>;
    assert.match((await ask(userA)).error, /NOT_DUE/);
    pass(31 * MIN);
    assert.match((await ask(adminA2)).error, /NOT_PARTICIPANT/);
    assert.equal(label((await ask(userA)).assigned_admin_blind_id), 'adminA2');
    const move = (to: any) => on(userA, () => relayClient.reissueTwinTickets({
      ticket_id: id, old_admin_blind_id: adminA1.identity.blindId, enterprise_blind_id: 'ent_a',
      to_new_admin: { recipient_blind_id: to.identity.blindId, recipient_pub_key: to.identity.pubHex, body: '{}' },
      notice: { recipient_blind_id: adminA1.identity.blindId, body: '{}' },
    })) as Promise<any>;
    assert.equal((await move(adminA1)).success, false);
    assert.equal((await move(adminB)).success, false);
    assert.equal((await move(userA)).success, false);
    assert.equal(counterOf(adminA2), 5);
    assert.equal((await move(adminA2)).success, true);
    assert.equal((await move(adminA2)).success, false);
  });

  await test('S08 a colleague who accepts the ticket gets his own period and the owner writes to him', async () => {
    const id = await openSlaTicket();
    await openApp(adminA1);
    pass(25 * MIN);
    await on(adminA1, () => sla.helpDeskTicketService.requestTicketTransfer(id, adminA2.identity.blindId, 'adminA2'));
    await openApp(adminA2);
    await on(adminA2, () => sla.helpDeskTicketService.acceptTicketTransfer(id));
    pass(10 * MIN);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), 'adminA2');
    const row = sql('SELECT * FROM whitedesk_ticket_sla WHERE ticket_id = ?', id)[0];
    assert.equal(label(row.admin_blind_id), 'adminA2');
    assert.equal(row.stage, 0);
  });
  // ---- Waiting tickets (pool) and counters ----
  const team = [gaA, adminA1, adminA2];
  const breakUntil = (min: number) => team.forEach((d) => setAdmin(d, `snooze_until = ${min ? Date.now() + min * MIN : 0}`));
  const holderOf = (id: string) => label(sql('SELECT recipient_blind_id r FROM transient_messages WHERE ticket_id = ?', id)[0]?.r);
  async function poolTickets(n: number): Promise<string[]> {
    for (const d of slaPeople) { d.messages = new Map(); d.tickets = new Map(); }
    d1.raw.exec('DELETE FROM transient_messages; DELETE FROM whitedesk_ticket_sla;');
    team.forEach((d) => setAdmin(d, 'counter = 10, is_active = 1'));
    breakUntil(600);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push(await on(userA, () => sla.helpDeskTicketService.createTicket(`Konu ${i}`, 'Mesaj', null, 'whitedesk', 'general')));
    assert.equal(sql('SELECT COUNT(*) n FROM transient_messages WHERE is_unassigned = 1')[0].n, n);
    return ids;
  }

  await test('P01 a new admin gets one ticket, then they take turns', async () => {
    setSla(false);
    for (const [d, c] of [[gaA, 200], [adminA1, 200], [adminA2, 0]] as any[]) setAdmin(d, `counter = ${c}, snooze_until = 0`);
    const got: Record<string, number> = {};
    for (let i = 0; i < 9; i++) {
      const id = await act(userA, newTicket());
      got[holderOf(id)] = (got[holderOf(id)] || 0) + 1;
    }
    assert.ok(Math.max(...Object.values(got)) <= 4 && Object.keys(got).length === 3, JSON.stringify(got));
  });

  await test('P02 waiting tickets are shared; the first admin who opens the app does not take them all', async () => {
    const ids = await poolTickets(6);
    breakUntil(0);
    await openApp(adminA1);
    const got = ids.map((id) => (adminA1.tickets.has(id) ? 'adminA1' : holderOf(id))).sort();
    assert.deepEqual(got, ['adminA1', 'adminA1', 'adminA2', 'adminA2', 'gaA', 'gaA']);
    assert.equal(adminA1.tickets.size, 2);
    assert.deepEqual(team.map(counterOf), [12, 12, 12]);
    await openApp(adminA2);
    assert.equal(adminA2.tickets.size, 2);
    await openApp(userA);
    const mine = [...adminA2.tickets.keys()][0] as string;
    assert.equal(label((userA.tickets.get(mine) as any).assigned_admin_blind_id), 'adminA2', 'the user knows his admin');
    assert.equal(label((adminA2.tickets.get(mine) as any).assigned_admin_blind_id), 'adminA2');
  });

  await test('P03 colleagues who come back within the hour keep their share; a longer absence does not hold tickets', async () => {
    const ids = await poolTickets(6);
    breakUntil(30);
    setAdmin(adminA1, 'snooze_until = 0');
    await openApp(adminA1);
    assert.equal(adminA1.tickets.size, 2);
    assert.equal(sql('SELECT COUNT(*) n FROM transient_messages WHERE is_unassigned = 1')[0].n, 4);
    pushes.length = 0;
    pass(31 * MIN);
    await cron();
    assert.equal(sql('SELECT COUNT(*) n FROM transient_messages WHERE is_unassigned = 1')[0].n, 0);
    assert.deepEqual(new Set(pushedTo()).has('adminA2'), true, 'woken without a visible notification');
    assert.ok(pushes.every((m) => !m.notification));
    const ids2 = await poolTickets(3);
    setAdmin(adminA1, 'snooze_until = 0');
    await openApp(adminA1);
    assert.equal(adminA1.tickets.size, 3, 'nobody else is back today');
    assert.equal(ids.length + ids2.length, 9);
  });

  await test('P04 a message written while the ticket waits reaches the same admin; a later colleague gets no unreadable ticket', async () => {
    const [id] = await poolTickets(1);
    setAdmin(gaA, 'counter = 50'); setAdmin(adminA2, 'counter = 0');
    // adminA2 "joined later": the envelope was not sealed for this id
    d1.raw.prepare('UPDATE transient_messages SET encrypted_payload = replace(encrypted_payload, ?, ?)').run(`"to":"${adminA2.identity.blindId}"`, '"to":"blind_x"');
    breakUntil(0);
    await openApp(adminA1);
    assert.equal(adminA1.tickets.size, 1);
    await on(userA, () => sla.helpDeskTicketService.replyToTicket(id, 'bir sey daha', false));
    await cron();
    await openApp(adminA2);
    assert.equal(adminA2.tickets.size, 0);
    await openApp(adminA1);
    assert.deepEqual((adminA1 as any).messages.get(id).map((m: any) => m.message), ['Mesaj', 'bir sey daha']);
  });

  await test('P05 a shared ticket nobody fetched in time is passed on by the server', async () => {
    setSla(true);
    const [id] = await poolTickets(1);
    setAdmin(adminA1, 'counter = 0');
    breakUntil(0);
    await cron();
    assert.equal(holderOf(id), 'adminA1');
    pass(31 * MIN);
    await cron();
    const next = holderOf(id);
    assert.ok(['adminA2', 'gaA'].includes(next), next);
    await openApp(adminA1);
    assert.equal(adminA1.tickets.size, 0);
    const dev = next === 'gaA' ? gaA : adminA2;
    await openApp(dev);
    await openApp(userA);
    assert.equal(label((userA.tickets.get(id) as any).assigned_admin_blind_id), next);
    assert.equal((userA.tickets.get(id) as any).sla_limit_minutes, 30);
  });
  await test('P06 a break stops new tickets and nothing else; a disabled admin cannot switch himself on', async () => {
    setSla(false);
    team.forEach((d) => setAdmin(d, 'counter = 10, snooze_until = 0, is_active = 1'));
    setAdmin(adminA1, 'counter = 0');
    const beat = (d: any, is_active: number, snooze_until?: number) =>
      on(d, () => relayClient.sendRosterHeartbeat({ blind_id: d.identity.blindId, enterprise_blind_id: 'ent_a', is_active, snooze_until, open_tickets: 0 }));
    await beat(adminA1, 0);
    assert.notEqual(holderOf(await act(userA, newTicket())), 'adminA1', 'passive without an end');
    const roster = (await on(adminA1, () => relayClient.fetchAdminRoster('ent_a'))) as any[];
    const self = roster.find((r) => r.blind_id === adminA1.identity.blindId);
    assert.equal(self?.is_active, 1, 'the authority stays during a break');
    assert.equal(self.is_online, false);
    await beat(adminA1, 1);
    assert.equal(holderOf(await act(userA, newTicket())), 'adminA1', 'back on duty');
    setAdmin(adminA1, 'is_active = 0');
    await beat(adminA1, 1);
    assert.equal(sql('SELECT is_active a FROM whitedesk_admins WHERE white_id = ?', adminA1.identity.blindId)[0].a, 0);
    setAdmin(adminA1, 'is_active = 1');
  });
  await test('P07 the kind of break is stored without its explanation, and a new phone takes the break over', async () => {
    const roster = (await import(pathToFileURL(out('sla.mjs')).href)).adminRosterService;
    const me = adminA1.identity.blindId;
    const row = () => sql('SELECT duty_status s, snooze_until u, last_duty_update t FROM whitedesk_admins WHERE white_id = ?', me)[0];
    const newPhone = () => {
      const store = new Map(adminA1.store);
      store.set('inwhite_id', me);
      store.set('inwhite_helpdesk_admin_enterprise_blind_id', 'ent_a');
      return { ...adminA1, store };
    };
    const first = newPhone();
    setAdmin(adminA1, "last_duty_update = 'old'");
    await on(first, () => roster.setBreakStatus(false, 3 * 1440, 'diger', 'Hastane randevusu'));
    assert.equal(row().s, 'other');
    assert.ok(row().u > Date.now() + 2 * 86_400_000);
    assert.notEqual(row().t, 'old');
    assert.ok(!JSON.stringify(sql('SELECT * FROM whitedesk_admins')).includes('Hastane'), 'the typed text stays on the phone');

    await on(first, () => roster.clearLocalStatus());
    const until = row().u;
    const second = newPhone();
    const seen: any[] = [];
    const stop = roster.subscribe((s: any) => seen.push(s));
    await on(second, () => roster.sendHeartbeat());
    stop();
    assert.equal(row().u, until, 'the first sign of life of a new phone does not end the break');
    const taken = (await on(second, () => roster.getBreakStatus())) as any;
    assert.deepEqual([taken.isActive, taken.subStatus, taken.snoozeUntil], [false, 'diger', until]);
    assert.equal(seen[0]?.isActive, false, 'the open window learns it');

    await on(second, () => roster.setBreakStatus(true));
    assert.deepEqual([row().s, row().u], ['online', 0]);
    await on(second, () => roster.setBreakStatus(false, 0, 'izinde'));
    await on(second, () => roster.clearLocalStatus());
    const third = newPhone();
    await on(third, () => roster.sendHeartbeat());
    const open = (await on(third, () => roster.getBreakStatus())) as any;
    assert.deepEqual([open.isActive, open.subStatus, open.snoozeUntil], [false, 'izinde', null], 'a break without an end');
    await on(third, () => roster.setBreakStatus(true));
    await on(third, () => roster.clearLocalStatus());
  });

  await test('P07 the Founder shares the TheWhite tickets like everybody once he turns himself on, never those of a customer', async () => {
    const beat = (is_active: number) =>
      on(founder, () => relayClient.sendRosterHeartbeat({ blind_id: founder.identity.blindId, enterprise_blind_id: ROOT_ENT, is_active, open_tickets: 0 }));
    setAdmin(founder, 'counter = 0'); setAdmin(rootAdmin, 'counter = 5, snooze_until = 0');
    await beat(0);
    assert.equal(holderOf(await act(gaA, newTicket('root_support'))), 'rootAdmin');
    await beat(1);
    assert.equal(holderOf(await act(gaA, newTicket('root_support'))), 'founder');
    setAdmin(founder, 'counter = 0');
    assert.notEqual(holderOf(await act(userA, newTicket())), 'founder');
  });

  // ---- Closing, rating, receipt, masking ----
  setSla(false);
  breakUntil(0);
  const settings = (over: any) => { G.__CONFIG__ = sla.policy.mergeAdvancedFeaturesConfig(over); };
  const at = (d: any, id: string) => d.tickets.get(id) as any;
  async function answeredTicket(): Promise<string> {
    const id = await openSlaTicket();
    await openApp(adminA1);
    await on(adminA1, () => sla.helpDeskTicketService.replyToTicket(id, 'cevap', true));
    await openApp(userA);
    assert.equal(at(userA, id).status, 'answered');
    return id;
  }
  const solve = (id: string) => on(adminA1, () => sla.helpDeskTicketService.markTicketResolved(id));

  await test('K01 "solved" asks the user; with the confirmation switched off it closes at once', async () => {
    settings({ closure: { requireUserConfirmation: true, autoCloseHours: 10 } });
    let id = await answeredTicket();
    assert.equal(await solve(id), 'asked');
    await openApp(userA);
    assert.equal(at(userA, id).status, 'answered');
    const { remindAt, closeAt } = sla.policy.getClosureTimes(at(userA, id), sla.policy.resolveClosurePolicy(G.__CONFIG__));
    assert.ok(remindAt <= Date.now() && closeAt > Date.now() + 9 * HOUR, 'the question comes at once');
    await on(userA, () => sla.helpDeskTicketService.replyToTicket(id, 'olmadı', false));
    assert.equal(at(userA, id).resolved_at, null);
    await openApp(adminA1);
    assert.equal(at(adminA1, id).resolved_at, null, 'an objection takes the mark back on both sides');
    settings({ closure: { requireUserConfirmation: false, autoCloseHours: 10 } });
    id = await answeredTicket();
    assert.equal(await solve(id), 'closed');
    await openApp(userA);
    assert.equal(at(userA, id).status, 'closed');
  });

  await test('K02 the ticket closes after the hours of the enterprise, never when the user wrote last', async () => {
    settings({ closure: { requireUserConfirmation: true, autoCloseHours: 10 } });
    const id = await answeredTicket();
    pass(9 * HOUR);
    await openApp(userA);
    assert.equal(at(userA, id).status, 'answered');
    pass(2 * HOUR);
    await openApp(userA);
    assert.equal(at(userA, id).status, 'closed');
    const other = await answeredTicket();
    await on(userA, () => sla.helpDeskTicketService.replyToTicket(other, 'hala bekliyorum', false));
    pass(60 * HOUR);
    await openApp(userA); await openApp(adminA1);
    assert.equal(at(userA, other).status, 'open');
    const third = await answeredTicket();
    pass(10.5 * HOUR);
    await openApp(adminA1);
    assert.equal(at(adminA1, third).status, 'answered', 'the phone of the user comes first');
    pass(1 * HOUR);
    await openApp(adminA1);
    assert.equal(at(adminA1, third).status, 'closed');
  });

  await test('K03 rating follows its switches; a refusal of the server is reported', async () => {
    const can = (rating: any, stage: string) => sla.policy.canRateTicket({ rating }, stage);
    assert.equal(can({ enabled: false, allowInstantRating: true }, 'rating_pending'), false);
    assert.equal(can({ enabled: true, allowInstantRating: false }, 'closed_cooling'), false);
    assert.equal(can({ enabled: true, allowInstantRating: false }, 'rating_pending'), true);
    assert.equal(can({ enabled: true, allowInstantRating: true }, 'closed_cooling'), true);
    const stage = () => sla.helpDeskTicketService.getTicketLifecycleStatus({ status: 'closed', closed_at: closedAt, updated_at: Date.now() }).stage;
    const closedAt = Date.now();
    assert.equal(stage(), 'closed_cooling');
    pass(2 * HOUR + 1);
    assert.equal(stage(), 'rating_pending');
    const res = await on(userA, () => sla.helpDeskTicketService.submitRatingWithDelay('YOK', 'ent_b', adminB.identity.blindId, 5, '')) as any;
    assert.equal(res.success, false, 'an admin of another enterprise cannot be rated');
    const own = await on(userA, () => sla.helpDeskTicketService.submitRatingWithDelay('T-1', 'ent_a', adminA1.identity.blindId, 5, '')) as any;
    assert.equal(own.success, true);
  });

  await test('K04 receipt: both phones sign the same conversation, also when a message was edited', async () => {
    settings({});
    const id = await answeredTicket();
    const answer = (adminA1 as any).messages.get(id).find((m: any) => m.message === 'cevap');
    await on(adminA1, () => sla.helpDeskTicketService.editMessage(answer.id, 'düzeltilmiş cevap', null, id));
    await on(adminA1, () => sla.helpDeskTicketService.replyToTicket(id, '!not iç not', true));
    await openApp(userA);
    assert.ok((userA as any).messages.get(id).some((m: any) => m.message === 'düzeltilmiş cevap'));
    await on(userA, () => sla.helpDeskTicketService.resolveTicketByUser(id, 'ok'));
    assert.equal(at(userA, id).receipt.state, 'waiting');
    await openApp(adminA1);
    assert.equal(at(adminA1, id).receipt.state, 'verified');
    await openApp(userA);
    const receipt = at(userA, id).receipt;
    assert.equal(receipt.state, 'verified');
    assert.deepEqual(receipt.signatures.map((s: any) => label(s.blind_id)), ['userA', 'adminA1']);
    for (const s of receipt.signatures) assert.equal(sla.receipts.isSignedBy(receipt, s, s.blind_id), true);
    assert.equal(sla.receipts.isSignedBy({ ...receipt, root: 'x' }, receipt.signatures[0], receipt.signatures[0].blind_id), false);
  });

  await test('K05 receipt: a changed copy is shown as a mismatch; reopening removes the receipt', async () => {
    const id = await answeredTicket();
    (adminA1 as any).messages.get(id).find((m: any) => m.message === 'cevap').message = 'başka bir şey';
    await on(userA, () => sla.helpDeskTicketService.resolveTicketByUser(id, 'ok'));
    await openApp(adminA1); await openApp(userA);
    assert.equal(at(adminA1, id).receipt.state, 'mismatch');
    assert.equal(at(userA, id).receipt.state, 'mismatch');
    await on(userA, () => sla.helpDeskTicketService.replyToTicket(id, 'bir soru daha', false));
    await openApp(adminA1);
    assert.equal(at(adminA1, id).status, 'open');
    assert.equal(at(adminA1, id).receipt, null);
    settings({ proofOfIntegrity: { enabled: false } });
    await on(userA, () => sla.helpDeskTicketService.resolveTicketByUser(id, 'ok'));
    assert.equal(at(userA, id).receipt, null, 'switched off: no receipt');
  });

  await test('K06 a stranger cannot edit a message or forge the second signature', async () => {
    settings({});
    const id = await answeredTicket();
    const mine = (userA as any).messages.get(id).find((m: any) => m.message === 'Mesaj');
    const notice = (p: any) => on(userA, () => lifecycle.applyTicketLifecycleNotice({ ticket_id: id, ...p }, adminA1.identity.blindId, userA.identity.blindId));
    assert.equal(await notice({ type: 'ticket_message_edited', message_id: mine.id, message: 'sahte' }), 'ignored');
    await on(userA, () => sla.helpDeskTicketService.resolveTicketByUser(id, 'ok'));
    const r = at(userA, id).receipt;
    assert.equal(await notice({ type: 'ticket_receipt_signed', root: r.root, closed_at: r.closed_at, signature: r.signatures[0] }), 'ignored');
    assert.equal(at(userA, id).receipt.state, 'waiting');
  });

  await test('K07 masking: real card, identity and IBAN numbers only; the screen follows the setting', async () => {
    const mask = (t: string) => sla.piiSanitizer.sanitize(t).sanitizedText;
    assert.ok(!mask('kart 4111 1111 1111 1111').includes('4111 1111'));
    assert.ok(!mask('kimlik 10000000146').includes('10000000146'));
    assert.ok(mask('sipariş 1234567890123456').includes('1234567890123456'), 'order number stays');
    assert.ok(mask('kargo 12345678901').includes('12345678901'), 'tracking number stays');
    sla.piiSanitizer.setDisplayOptions(null);
    assert.equal(sla.piiSanitizer.display('kimlik 10000000146'), 'kimlik 10000000146');
    sla.piiSanitizer.setDisplayOptions(sla.policy.resolveEffectivePiiOptions({}));
    assert.ok(!sla.piiSanitizer.display('kimlik 10000000146').includes('10000000146'));
  });

  await test('K08 radio: only members of the chosen units start it, admins always', async () => {
    const radio = (userOrgId: any, isAdmin = false) =>
      sla.policy.resolveRadioBroadcastVisibility({ config: { pushToTalk: { allowedOrgs: ['saha'] } }, hasLive: true, isAdmin, userOrgId });
    assert.deepEqual([radio('saha'), radio('Saha'), radio('depo'), radio(null), radio(undefined, true)], [true, true, false, false, true]);
    assert.equal(sla.policy.resolveRadioBroadcastVisibility({ config: {}, hasLive: true, isAdmin: false }), true, 'no unit chosen: everybody');
  });
  G.__CONFIG__ = null; r2.clear();
  for (const d of slaPeople) { delete d.messages; d.tickets = new Map(); }
  d1.raw.exec('DELETE FROM transient_messages');
  order();
  pushes.length = 0;

  await test('M01 the role is read from the phone; the server is asked once in 24 hours', async () => {
    androidOf(adminA1);
    requestCount = [];
    assert.equal(await on(adminA1, () => auth.getAdminRole(adminA1.identity.blindId)), 'admin');
    assert.equal(requestCount.length, 1, 'first time');
    for (let i = 0; i < 20; i++) {
      pass(HOUR);
      assert.equal(await on(adminA1, () => auth.getAdminRole(adminA1.identity.blindId)), 'admin');
    }
    assert.equal(requestCount.length, 1, `${requestCount.length} requests in 20 hours`);
    pass(5 * HOUR);
    await on(adminA1, () => auth.getAdminRole(adminA1.identity.blindId));
    assert.equal(requestCount.length, 2, 'after 24 hours');
  });

  await test('M02 revoking an admin: silent push, then the phone asks and loses the role; nobody else is signalled', async () => {
    androidOf(adminA2);
    await on(adminA2, () => auth.getAdminRole(adminA2.identity.blindId));
    pushes.length = 0; liveSignals.length = 0; events.length = 0;
    const res = await call(gaA, '/api/station/admins', { action: 'remove', target_blind_id: adminA2.identity.blindId, enterprise_blind_id: 'ent_a' });
    assert.equal(res.ok, true);
    assert.deepEqual(pushedTo(), ['adminA2']);
    const m = pushes[0];
    assert.equal(m.notification, undefined);
    assert.deepEqual(Object.keys(m.data).sort(), ['callerWhiteId', 'silent', 'type'], 'no title and no text');
    assert.equal(m.data.silent, 'authority_refresh');
    assert.equal(m.data.callerWhiteId, adminA2.identity.blindId, 'older app versions drop a message from oneself silently');
    assert.equal(m.android.ttl, '2419200s');
    assert.deepEqual(liveSignals.map((x) => [x.room, x.body.action]), [['ent_a', 'REFRESH']]);
    pass(2 * 60_000);
    adminA2.native.push();
    await on(adminA2, () => auth.getAdminRole(adminA2.identity.blindId));
    assert.equal(adminA2.store.get('inwhite_helpdesk_admin_role'), 'none');
    assert.deepEqual(events.map((e) => [e.who, e.previousRole, e.role]), [['adminA2', 'admin', 'none']]);
    assert.equal(adminA2.native.pending(), 0);
    assert.equal(bind(adminA2).status, 'approved', 'stays a user of the enterprise');
  });

  await test('M03 only the global admin of the own enterprise deletes a user; an admin must be revoked first', async () => {
    const del = (dev: any, target: any, ent = 'ent_a') => call(dev, '/api/station/users', { action: 'delete', user_blind_id: target.identity.blindId, enterprise_blind_id: ent });
    assert.equal((await del(adminA1, userA)).status, 403);
    assert.equal((await del(gaB, userA)).status, 403);
    assert.equal((await del(gaB, userA, 'ent_b')).status, 403, 'user of another enterprise');
    assert.equal((await del(founder, userA)).status, 403, 'TheWhite has no authority inside a customer enterprise');
    assert.equal((await del(gaA, adminA1)).status, 409);
    assert.equal(bind(userA).status, 'approved');
  });

  await test('M04 deleted user: server keeps the ban, drops waiting messages, admins keep the ticket', async () => {
    androidOf(userA);
    makeMember(userA, 'ent_a');
    await on(userA, () => auth.getAdminRole(userA.identity.blindId));
    const id = await sharedTicket(userA, [adminA1], adminA1);
    userA.tickets.set('TKT-OTHER', { id: 'TKT-OTHER', enterprise_blind_id: 'ent_b', user_blind_id: userA.identity.blindId });
    const wait = (rid: string, to: string, from: string) =>
      d1.raw.prepare(`INSERT INTO transient_messages (id, ticket_id, recipient_blind_id, sender_blind_id, encrypted_payload, enterprise_blind_id, created_at, expires_at) VALUES (?, ?, ?, ?, 'WD1:x', 'ent_a', 1, 9e15)`).run(rid, id, to, from);
    wait('to_user', userA.identity.blindId, adminA1.identity.blindId);
    wait('to_admin', adminA1.identity.blindId, userA.identity.blindId);
    pushes.length = 0;
    assert.equal(await on(gaA, () => auth.blockOrDeleteUser(userA.identity.blindId, 'ent_a', 'delete')), true);
    assert.deepEqual(bind(userA), { status: 'removed', e: 'ent_a' });
    assert.deepEqual(sql('SELECT id FROM transient_messages').map((x) => x.id), ['to_admin']);
    assert.deepEqual(pushedTo(), ['userA']);
    assert.ok(adminA1.tickets.has(id), 'admin copy');
    assert.ok(userA.tickets.has(id), 'the phone has not asked yet');
  });

  await test('M05 the deleted phone cannot let itself in again, in no way', async () => {
    const again = await on(userA, () => phone.relayClient.syncUserBinding({ enterprise_blind_id: 'ent_a', org_pub: 'proof' })) as any;
    assert.equal(again.success, false);
    assert.equal((await on(userA, () => phone.relayClient.allocateTicketAdmin({ enterprise_blind_id: 'ent_a', category: 'general' })) as any)?.success || false, false);
    const move = await call(adminA1, '/api/station/users', { action: 'reassign', user_blind_id: userA.identity.blindId, enterprise_blind_id: 'ent_a', unit_id: 'x' });
    assert.equal(move.status, 409, 'changing the unit of an old ticket');
    assert.equal((await call(gaB, '/api/station/users', { action: 'block', user_blind_id: userA.identity.blindId, enterprise_blind_id: 'ent_b' })).status, 403);
    const sealed = wdCrypto.sealTextToPublicKey(userA.identity.pubHex, 'x');
    const send = await call(adminA1, '/api/relay/send', { ticket_id: 'T', recipient_blind_id: userA.identity.blindId, enterprise_blind_id: 'ent_a', encrypted_payload: sealed });
    assert.equal(send.status, 403, `nothing is stored for a deleted user: ${JSON.stringify(send.data)}`);
    assert.deepEqual(bind(userA), { status: 'removed', e: 'ent_a' });
  });

  await test('M06 app closed during the push: at the next start the enterprise and its tickets are erased', async () => {
    events.length = 0;
    pass(2 * 60_000);
    userA.native.push();
    await on(userA, () => auth.getAdminRole(userA.identity.blindId));
    assert.deepEqual([...userA.tickets.keys()], ['TKT-OTHER'], 'only tickets of that enterprise');
    for (const k of ['user_org_blind_id', 'user_org_pub', 'user_enterprise_name', 'user_org_id']) assert.equal(userA.store.has(`inwhite_helpdesk_${k}`), false, k);
    assert.deepEqual(events.map((e) => [e.who, e.removedFromEnterprise]), [['userA', 'ent_a']]);
    assert.equal(userA.native.pending(), 0);
  });

  await test('M07 a new code lets the user in again, and a later check does not erase anything', async () => {
    const code = (await call(gaA, '/api/codes/create', { type: 'user', enterprise_blind_id: 'ent_a' })).data.code;
    const claim = await call(userA, '/api/codes/claim', { code });
    assert.equal(claim.ok, true, JSON.stringify(claim.data));
    assert.deepEqual(bind(userA), { status: 'approved', e: 'ent_a' });
    makeMember(userA, 'ent_a');
    userA.tickets.set('TKT-NEW', { id: 'TKT-NEW', enterprise_blind_id: 'ent_a', user_blind_id: userA.identity.blindId });
    pass(25 * HOUR);
    await on(userA, () => auth.getAdminRole(userA.identity.blindId));
    assert.ok(userA.tickets.has('TKT-NEW'));
    assert.equal(userA.store.get('inwhite_helpdesk_user_org_blind_id'), 'ent_a');
  });

  await test('M08 a name follows its owner to a new phone, and one saved offline is sent later', async () => {
    const onServer = () => sql('SELECT alias a FROM whitedesk_user_bindings WHERE user_blind_id = ?', userA.identity.blindId)[0].a;
    const KEY = 'inwhite_helpdesk_custom_alias';
    const ask = (dev: any) => on(dev, () => auth.syncAuthoritativeRoleFromServer());
    await on(userA, () => auth.setCustomAlias(userA.identity.blindId, 'Ada Deniz', false));
    assert.equal(onServer(), 'Ada Deniz');

    const newPhone = { ...userA, store: new Map(userA.store) };
    newPhone.store.delete(KEY);
    await ask(newPhone);
    assert.equal(newPhone.store.get(KEY), 'Ada Deniz', 'the user gets the name back');

    const real = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('offline'); }) as any;
    try { await on(userA, () => auth.setCustomAlias(userA.identity.blindId, 'Ada Kaya', false)); } finally { globalThis.fetch = real; }
    assert.equal(onServer(), 'Ada Deniz');
    await ask(userA);
    assert.deepEqual([userA.store.get(KEY), onServer()], ['Ada Kaya', 'Ada Kaya'], 'the old name on the server does not win');
    assert.equal(userA.store.has('whitedesk_alias_unsent'), false);

    // Erased without a connection: the erased name must not come back
    globalThis.fetch = (async () => { throw new Error('offline'); }) as any;
    try { await on(userA, () => auth.setCustomAlias(userA.identity.blindId, '', false)); } finally { globalThis.fetch = real; }
    await on(userA, () => auth.sendUnsentAlias());
    await ask(userA);
    assert.deepEqual([userA.store.has(KEY), onServer()], [false, '']);

    // The filler of the server is not a name
    d1.raw.prepare("UPDATE whitedesk_user_bindings SET alias = 'User' WHERE user_blind_id = ?").run(userA.identity.blindId);
    await ask(userA);
    assert.equal(userA.store.has(KEY), false);
    userA.store.set(KEY, 'Ada Deniz');
    await ask(userA);
    assert.equal(onServer(), 'Ada Deniz', 'a name only the phone knows is sent');
  });

  await test('M08 replaced global admin: old one, new one and waiting senders are signalled', async () => {
    d1.raw.exec('DELETE FROM transient_messages');
    d1.raw.prepare(`INSERT INTO transient_messages (id, ticket_id, recipient_blind_id, sender_blind_id, encrypted_payload, enterprise_blind_id, created_at, expires_at) VALUES ('w1', 'T1', ?, ?, 'WD1:x', 'ent_b', 1, 9e15)`).run(gaB.identity.blindId, userB.identity.blindId);
    pushes.length = 0;
    const res = await call(founder, '/api/station/admins', { action: 'replace_global_admin', role: 'global_admin', target_blind_id: adminB.identity.blindId, enterprise_blind_id: 'ent_b' });
    assert.equal(res.ok, true, JSON.stringify(res.data));
    assert.deepEqual(pushedTo(), ['adminB', 'gaB', 'userB']);
  });

  await test('M09 member numbers are counted only on request and without deleted users', async () => {
    const without = (await call(gaA, '/api/enterprises/config?enterprise_blind_id=ent_a&stats=0')).data;
    assert.equal(without.enterprise.enterprise_blind_id, 'ent_a');
    assert.equal(without.stats, undefined);
    const before = (await call(gaA, '/api/enterprises/config?enterprise_blind_id=ent_a')).data.stats.user_count;
    d1.raw.exec("INSERT INTO whitedesk_user_bindings (user_blind_id, enterprise_blind_id, status) VALUES ('blind_gone', 'ent_a', 'removed')");
    assert.equal((await call(gaA, '/api/enterprises/config?enterprise_blind_id=ent_a')).data.stats.user_count, before);
  });

  await test('M10 a new server instance checks the schema with one read instead of replaying it', async () => {
    fs.copyFileSync(out('worker.mjs'), out('worker2.mjs'));
    const fresh = (await import(pathToFileURL(out('worker2.mjs')).href)).default;
    const seen: string[] = [];
    const counting = { ...d1, prepare: (q: string) => (seen.push(q), d1.prepare(q)) };
    await fresh.fetch(new Request('https://api.whitedesk.one/api/license/plans'), { ...env, DB: counting });
    assert.equal(seen.filter((q) => /^\s*(CREATE|ALTER|DROP|PRAGMA)/i.test(q)).length, 0);
    assert.equal(seen.length, 2, seen.join(' || '));
  });

  await test('M11 the public key is stored once, not on every request', async () => {
    const at = () => sql('SELECT updated_at u FROM whitedesk_public_keys WHERE blind_id = ?', gaA.identity.blindId)[0].u;
    const first = at();
    pass(60_000);
    await call(gaA, '/api/auth/me');
    assert.equal(at(), first);
  });

  await test('M12 a call signal wakes only the other phones of that room', async () => {
    liveSignals.length = 0;
    const post = (roomName: string) => call(adminA1, '/api/signal', { roomName, role: 'callee', signalType: 'hangup' });
    await post('whitedesk_call_TKT-1');
    await post('whitedesk_user_signal_x');
    assert.deepEqual(liveSignals.map((x) => x.room), ['signal_room:whitedesk_call_tkt-1']);
    assert.ok(liveSignals[0].url.endsWith(`except=${adminA1.identity.blindId}`));

    const sent: string[] = [];
    const socket = (tag: string) => ({ tag, send: (t: string) => sent.push(`${tag}:${t}`) });
    const sockets = [socket('me'), socket('peer')];
    const room = new workerModule.WhiteDeskAuthDO(
      { setWebSocketAutoResponse: () => {}, getWebSockets: (t?: string) => sockets.filter((w) => !t || w.tag === t), getTags: (w: any) => [w.tag] },
      env
    );
    await room.fetch(new Request('https://x/wake-room?except=me', { method: 'POST' }));
    assert.deepEqual(sent, ['peer:{"type":"SIGNAL"}']);
    sent.length = 0;
    const act = (action: string) => room.fetch(new Request('https://x/dispatch-action', { method: 'POST', body: JSON.stringify({ action, targetWhiteId: 'peer' }) }));
    await act('REFRESH');
    await act('REVOKE');
    assert.deepEqual(sent.map((x) => JSON.parse(x.slice(5)).type), ['AUTH_REFRESH', 'AUTH_ACTION']);
    const outside = await worker.fetch(new Request('https://api.whitedesk.one/wake-room?room=whitedesk_call_1', { method: 'POST' }), env);
    assert.equal(outside.status, 404, 'not reachable from outside');
  });

  await test('M14 rooms are closed to outsiders: radio per enterprise, direct room only for its owner, calls only for people who can reach each other', async () => {
    const post = (d: any, roomName: string, extra: any = {}) => call(d, '/api/signal', { roomName, role: 'caller', signalType: 'offer', sdp: 'v=0 m=audio', ...extra });
    const read = (d: any, room: string) => call(d, `/api/signal?roomName=${room}&role=callee`).then((r) => r.data);
    const radio = 'wd_ptt_t_ent_a_org_all';
    assert.equal((await post(adminA1, radio)).status, 200);
    assert.equal((await post(userB, radio)).status, 403);
    assert.equal((await post(founder, radio)).status, 403, 'the Founder has no radio inside a customer enterprise');
    // a phone that does not know its enterprise lands in its own, never in a fixed customer's room
    d1.raw.exec('DELETE FROM ephemeral_signals');
    assert.equal((await post(userB, 'wd_ptt_t_unassigned_org_all')).status, 200);
    assert.deepEqual(sql('SELECT room_name r FROM ephemeral_signals').map((x) => x.r), ['wd_ptt_t_ent_b_org_all']);
    const direct = `whitedesk_user_signal_${userA.identity.blindId}`;
    assert.equal((await post(adminA1, direct)).status, 200);
    assert.equal((await post(adminB, direct)).status, 403);
    const room = 'whitedesk_call_abc123';
    assert.equal((await post(adminA1, room)).status, 200);
    assert.equal((await post(userA, room, { role: 'callee', signalType: 'answer' })).status, 200);
    assert.equal((await post(userB, room)).status, 403);
    assert.ok((await read(userA, room))?.found, 'the called person reads the call');
    assert.ok(!(await read(userB, room))?.found);
    assert.ok(!(await read(adminA1, direct))?.found, 'nobody reads the direct room of somebody else');
    assert.equal((await post(gaA, 'whitedesk_call_support1')).status, 200);
    assert.equal((await post(founder, 'whitedesk_call_support1', { role: 'callee', signalType: 'answer' })).status, 200, 'support line');
  });

  await test('M15 the same unit, app, category and ticket id in two enterprises stay apart; app requests and logs carry the enterprise', async () => {
    const betaGa = device('betaGa', 'global_admin', 'ent_b');
    const [alphaUser, betaUser] = [device('alphaUser', 'user', 'ent_a'), device('betaUser', 'user', 'ent_b')];
    for (const [d, name] of [[gaA, 'Alpha'], [betaGa, 'Beta']] as const) {
      assert.equal((await call(d, '/api/station/orgs', { unit_id: 'field', name })).status, 200);
      assert.equal((await call(d, '/api/station/apps', { app_id: 'crm', name })).status, 200);
      assert.equal((await call(d, '/api/station/categories', { category_id: 'billing', categories: [{ id: 'billing', name }] })).status, 200);
    }
    for (const [d, name] of [[gaA, 'Alpha'], [betaGa, 'Beta']] as const) {
      assert.equal((await call(d, '/api/station/orgs')).data.orgs.find((x: any) => x.unit_id === 'field').name, name);
      assert.equal((await call(d, '/api/station/apps')).data.apps.find((x: any) => x.app_id === 'crm').name, name);
      const cat = (await call(d, '/api/station/categories')).data.categories.filter((x: any) => x.category_id === 'billing');
      assert.deepEqual(cat.map((x: any) => JSON.parse(x.categories)[0].name), [name]);
    }
    assert.equal((await call(alphaUser, '/api/tickets/ratings', { ticket_id: 'same', admin_blind_id: adminA1.identity.blindId, score: 5 })).status, 200);
    assert.equal((await call(betaUser, '/api/tickets/ratings', { ticket_id: 'same', admin_blind_id: betaGa.identity.blindId, score: 2 })).status, 200);
    assert.equal((await call(alphaUser, '/api/tickets/ratings', { ticket_id: 'same', admin_blind_id: adminA1.identity.blindId, score: 4 })).status, 200);
    assert.deepEqual(sql("SELECT score s FROM whitedesk_ticket_ratings WHERE ticket_id = 'same' ORDER BY enterprise_blind_id").map((x) => x.s), [4, 2]);

    const requests = '/api/station/app-requests';
    for (const d of [alphaUser, betaUser]) assert.equal((await call(d, requests, { action: 'submit', app_id: 'erp', app_name: 'ERP' })).status, 200);
    assert.equal((await call(gaA, requests)).data.requests.length, 1, 'only the own enterprise');
    assert.equal((await call(adminA1, requests)).status, 403);
    assert.equal((await call(founder, requests)).data.requests.length, 0);
    assert.equal((await call(gaA, requests, { action: 'approve', app_id: 'erp' })).status, 200);
    assert.equal((await call(alphaUser, `${requests}?app_id=erp`)).data.status, 'registered');
    assert.equal((await call(betaUser, `${requests}?app_id=erp`)).data.status, 'pending');

    assert.equal((await call(betaUser, '/api/audit/log', { module: 'system', event_code: 'M15' })).status, 200);
    assert.equal(sql("SELECT enterprise_blind_id e FROM whitedesk_system_logs WHERE event_code = 'M15'")[0].e, 'ent_b');
    d1.raw.exec("DELETE FROM whitedesk_ticket_ratings WHERE ticket_id = 'same'; DELETE FROM whitedesk_units WHERE unit_id = 'field'; DELETE FROM whitedesk_apps; DELETE FROM whitedesk_categories; DELETE FROM whitedesk_app_requests");
    d1.raw.exec(`DELETE FROM whitedesk_admins WHERE white_id = '${betaGa.identity.blindId}'; DELETE FROM whitedesk_user_bindings WHERE user_blind_id IN ('${alphaUser.identity.blindId}', '${betaUser.identity.blindId}')`);
  });

  await test('M13 call watcher: reads on a signal, every 10 s otherwise, and on every tick without a live connection', async () => {
    const RealWS = G.WebSocket;
    const opened: any[] = [];
    G.WebSocket = class { constructor() { opened.push(this); } close() { (this as any).onclose?.(); } };
    const w = phone.signalWaker;
    const reads = (n: number) => { let c = 0; for (let i = 0; i < n; i++) { pass(900); if (w.shouldRead('whitedesk_call_1', adminA1.identity.blindId)) c++; } return c; };
    assert.equal(reads(20), 20, 'server without room signals: as before');
    opened[0].onmessage({});
    assert.equal(reads(1), 1, 'after connecting');
    assert.equal(reads(24), 2, 'about 22 quiet seconds');
    opened[0].onmessage({});
    assert.equal(reads(2), 1, 'a signal is read at the next tick');
    w.readAgain();
    assert.equal(reads(1), 1);
    opened[0].onclose();
    assert.equal(reads(5), 5, 'connection lost');
    G.WebSocket = RealWS;
  });

  // ---- wdrun Deploy + Panel: the real panel service against the real Worker and the real app code ----
  const { createPanelService } = await import(pathToFileURL(path.join(ROOT, 'scripts/wdrun-panel.mjs')).href);
  const idsFile = path.join(TMP_DIR, 'panel-ids.json');
  const runSql = async (q: string) => (/^\s*SELECT/i.test(q) ? sql(q) : (d1.raw.exec(q), []));
  const panelOf = () => createPanelService({ baseUrl: 'https://api.whitedesk.one', executeSql: runSql, idsFile });
  const panel = panelOf();
  const addEnt = (id: string, name: string, isTest: number) => {
    ents[id] = name;
    d1.raw.prepare('INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, org_pub, is_founder_enterprise, is_test_enterprise, created_at) VALUES (?, ?, ?, 0, ?, 1)').run(id, name, '', isTest);
  };
  addEnt('ent_test', 'Deneme', 1);
  const prefixOf: Record<string, string> = { global_admin: 'ga_cosmos_', admin: 'adm_oper_', user: 'usr_div_', founder: 'tw_founder_' };
  const codeFor = (type: string, ent: string) => {
    const raw = prefixOf[type] + crypto.randomBytes(24).toString('hex');
    d1.raw
      .prepare("INSERT INTO whitedesk_recovery_hashes (hash, type, enterprise_blind_id, unit_id, app_id, categories, used, uses_count, max_uses, expires_at, created_at) VALUES (?, ?, ?, 'default', 'whitedesk', '[\"all\"]', 0, 0, 1, ?, 1)")
      .run('sha256:' + crypto.createHash('sha256').update(raw).digest('hex'), type, ent, Date.now() + HOUR);
    return raw;
  };
  const traces = (id: string) =>
    ['whitedesk_admins WHERE white_id', 'whitedesk_user_bindings WHERE user_blind_id', 'transient_messages WHERE recipient_blind_id', 'transient_messages WHERE sender_blind_id', 'whitedesk_public_keys WHERE blind_id']
      .reduce((n, w) => n + sql(`SELECT COUNT(*) n FROM ${w} = ?`, id)[0].n, 0);

  await test('W01 Deploy works only in a test enterprise and never with a Founder code; the code stays unused', async () => {
    const real = codeFor('user', 'ent_a');
    await assert.rejects(panel.deploy({ code: real, minutes: 30 }), /test kuruluşunda/);
    await assert.rejects(panel.deploy({ code: codeFor('founder', ROOT_ENT), minutes: 30 }), /uygun değil/);
    await assert.rejects(panel.deploy({ code: codeFor('user', 'ent_test'), minutes: 5 }), /süre/);
    assert.equal(sql('SELECT used u FROM whitedesk_recovery_hashes WHERE hash = ?', 'sha256:' + crypto.createHash('sha256').update(real).digest('hex'))[0].u, 0);
    assert.deepEqual(panel.list(), []);
  });

  let tUser: any;
  let tAdmin: any;
  await test('W02 two test identities: ticket, answer and question pass through the live server; the key is never stored or shown', async () => {
    tAdmin = await panel.deploy({ code: codeFor('admin', 'ent_test'), minutes: 120 });
    tUser = await panel.deploy({ code: codeFor('user', 'ent_test'), minutes: 30 });
    assert.equal(sql('SELECT alias a FROM whitedesk_admins WHERE white_id = ?', tAdmin.id)[0].a, tAdmin.alias);
    const { id } = await panel.createTicket(tUser.id, { subject: 'Yazıcı', message: 'çalışmıyor' });
    assert.equal(sql('SELECT encrypted_payload p FROM transient_messages WHERE ticket_id = ?', id)[0].p.startsWith('WD1:'), true);
    let v = await panel.view(tAdmin.id);
    assert.deepEqual([v.tickets[0].subject, v.tickets[0].mine, v.tickets[0].messages[0].text], ['Yazıcı', false, 'çalışmıyor']);
    await panel.reply(tAdmin.id, { ticketId: id, message: 'bakıyorum' });
    v = await panel.view(tUser.id);
    assert.deepEqual([v.tickets[0].status, v.tickets[0].messages.length], ['answered', 2]);
    await panel.reply(tUser.id, { ticketId: id, message: 'teşekkürler' });
    assert.equal((await panel.view(tAdmin.id)).tickets[0].messages.at(-1).text, 'teşekkürler');
    assert.equal(sql('SELECT COUNT(*) n FROM transient_messages WHERE ticket_id = ?', id)[0].n, 0, 'everything confirmed');
    const ids = fs.readFileSync(idsFile, 'utf8');
    assert.deepEqual(JSON.parse(ids).map((x: any) => Object.keys(x).sort().join()), ['enterpriseId,id', 'enterpriseId,id']);
    assert.equal(/priv/i.test(JSON.stringify([panel.list(), v])), false);
  });

  await test('W03 the real app and the panel understand each other in both directions', async () => {
    setAdmin({ identity: { blindId: tAdmin.id } }, `snooze_until = ${Date.now() + 9e8}`);
    const phoneAdmin = device('phoneAdmin', 'admin', 'ent_test');
    const phoneUser = device('phoneUser', 'user', 'ent_test');
    everyone.push(phoneAdmin, phoneUser);
    const { id } = await panel.createTicket(tUser.id, { subject: 'Telefona', message: 'merhaba' });
    G.__DEVICE__ = phoneAdmin;
    const got = (await relayClient.fetchRelayInbox({ ticket_id: id })).map((m: any) => ({ id: m.id, ...JSON.parse(m.encrypted_payload) }));
    assert.equal(got[0].initial_message.message, 'merhaba');
    assert.ok(pushes.some((m) => m.topic === phoneAdmin.identity.blindId), 'the phone is notified');
    phoneAdmin.tickets.set(id, got[0].ticket);
    await as(phoneAdmin, () => helpDeskTicketService.replyToTicket(id, 'telefondan yanıt', true));
    assert.equal((await panel.view(tUser.id)).tickets.find((t: any) => t.id === id).messages.at(-1).text, 'telefondan yanıt');
    setAdmin(phoneAdmin, 'is_active = 0');
    setAdmin({ identity: { blindId: tAdmin.id } }, 'snooze_until = 0');
    const own = await act(phoneUser, newTicket());
    const t = (await panel.view(tAdmin.id)).tickets.find((x: any) => x.id === own);
    assert.equal(t.messages[0].text, 'Mesaj');
    await panel.reply(tAdmin.id, { ticketId: own, message: 'panelden yanıt' });
    G.__DEVICE__ = phoneUser;
    assert.equal(JSON.parse((await relayClient.fetchRelayInbox({ ticket_id: own }))[0].encrypted_payload).message.message, 'panelden yanıt');
  });

  await test('W04 at the end of the time the identity, its authority and its waiting messages are gone', async () => {
    await panel.createTicket(tUser.id, { subject: 'Son', message: 'bekliyor' });
    assert.ok(traces(tUser.id) > 0);
    pass(31 * 60_000);
    await assert.rejects(panel.view(tUser.id), /süresi doldu/);
    await panel.sweep();
    assert.equal(traces(tUser.id), 0);
    assert.deepEqual(panel.list().map((p: any) => p.id), [tAdmin.id]);
    assert.ok(traces(tAdmin.id) > 0);
  });

  await test('W05 wdrun ended without cleaning up: the next start removes what was left', async () => {
    const next = panelOf();
    await next.start();
    assert.equal(traces(tAdmin.id), 0);
    assert.equal(fs.existsSync(idsFile), false);
    await next.stop();
    await panel.stop();
    d1.raw.exec("DELETE FROM whitedesk_admins WHERE enterprise_blind_id = 'ent_test'; DELETE FROM whitedesk_user_bindings WHERE enterprise_blind_id = 'ent_test'; DELETE FROM transient_messages");
  });

  // ---- Federal Data Harvest: real phone code, real Worker, R2 in memory ----
  const packs: Buffer[] = [];
  G.__PACK__ = {
    appendToPack: async (b64: string) => { packs.push(Buffer.from(b64, 'base64')); return { packId: `p${packs.length - 1}`, byteOffset: 0, byteLength: packs[packs.length - 1].length }; },
    readPackSlice: async (id: string) => packs[Number(id.slice(1))].toString('base64'),
  };
  phone.registerSecureRandomProvider((n: number) => new Uint8Array(crypto.randomBytes(n)));
  const H = phone.federalHarvestService;
  const gaH = device('gaH', 'global_admin', 'ent_b');
  const a1 = device('a1', 'admin', 'ent_b');
  const a2 = device('a2', 'admin', 'ent_b');
  const u1 = device('u1', 'user', 'ent_b');
  const people = [gaH, a1, a2, u1];
  everyone.push(...people);
  d1.raw.exec(`DELETE FROM whitedesk_admins WHERE enterprise_blind_id = 'ent_b' AND white_id IN ('${gaB.identity.blindId}', '${adminB.identity.blindId}')`);
  d1.raw.exec(`DELETE FROM whitedesk_user_bindings WHERE user_blind_id = '${userB.identity.blindId}'`);
  for (const d of people) {
    androidOf(d);
    (d as any).messages = new Map();
    if (d.role !== 'user') {
      d.store.set('inwhite_helpdesk_admin_enterprise_blind_id', 'ent_b');
      d.store.set('inwhite_helpdesk_admin_enterprise_name', 'Beta');
    }
  }
  const put = (dev: any, id: string, updated: number, over: any = {}) => {
    const t = { id, enterprise_blind_id: 'ent_b', unit_id: 'default', app_id: 'whitedesk', subject: `Konu ${id}`, status: 'open', user_blind_id: u1.identity.blindId, created_at: 5, updated_at: updated, ...over };
    dev.tickets.set(id, t);
    if (!dev.messages.has(id)) dev.messages.set(id, []);
    return t;
  };
  const say = (dev: any, ticket: string, id: string, text: string, over: any = {}) =>
    dev.messages.get(ticket).push({ id, ticket_id: ticket, app_id: 'whitedesk', is_admin: dev.role !== 'user', message: text, created_at: 5 + dev.messages.get(ticket).length, ...over });
  const wakePhone = (dev: any) => on(dev, async () => { await auth.syncAuthoritativeRoleFromServer(); await phone.harvestWork.finishHarvestWork(); });
  const startAll = () => on(gaH, () => H.startHarvest({ roles: ['admin', 'user'], unitId: null, appId: null })) as Promise<any>;

  const big = new Uint8Array(crypto.randomBytes(5 * 1024 * 1024 + 123));
  const pack = await on(a1, () => phone.packfileStore.appendEncryptedAttachment(big, 'plan.pdf')) as any;
  put(a1, 'TKT-1', 100);
  say(a1, 'TKT-1', 'm1', 'merhaba, gizli metin');
  say(a1, 'TKT-1', 'm2', 'yalnız yöneticiler', { is_internal: true, attachments: [{ name: 'plan.pdf', type: 'application/pdf', data: pack.uri }] });
  put(a2, 'TKT-1', 200, { status: 'closed' });
  say(a2, 'TKT-1', 'm1', 'merhaba, gizli metin');
  say(a2, 'TKT-1', 'm2', 'yalnız yöneticiler', { is_internal: true, attachments: [{ name: 'plan.pdf', type: 'application/pdf', data: '' }] });
  say(a2, 'TKT-1', 'm3', 'kapatıldı');
  put(a2, 'TKT-OTHER', 1, { enterprise_blind_id: 'ent_a' });
  put(gaH, 'TKT-OWN', 3);
  put(u1, 'TKT-DEFAULT', 3, { enterprise_blind_id: 'default' });
  let job = '';

  await test('H01 the order reaches every admin and user of the enterprise by silent signal, nobody else', async () => {
    pushes.length = 0;
    const r = await startAll();
    job = r.jobId;
    assert.equal(r.targets, 3);
    assert.deepEqual(pushedTo(), ['a1', 'a2', 'u1']);
    for (const m of pushes) {
      assert.equal(m.notification, undefined);
      assert.deepEqual([m.data.type, m.data.silent, m.data.callerWhiteId], ['helpdesk_message', 'authority_refresh', m.topic], 'silent on every app version');
    }
    const p = await on(gaH, () => H.collect(job)) as any;
    assert.deepEqual([p.waiting, p.delivered, p.collected, p.totals.tickets], [3, 0, 0, 1], 'own ticket is there, the phones are still missing');
  });

  await test('H02 the phones upload sealed packages to R2; neither R2 nor D1 holds readable text', async () => {
    await wakePhone(a1);
    assert.ok(r2.size >= 3, `${r2.size} parts for 5 MB`);
    assert.ok([...r2.keys()].every((k) => k.startsWith(`harvest/${job}/${a1.identity.blindId}/`)));
    const stored = Buffer.concat([...[...r2.values()].map((v) => Buffer.from(v)), Buffer.from(JSON.stringify(sql('SELECT * FROM whitedesk_harvest_targets')))]);
    for (const secret of ['gizli metin', 'plan.pdf', 'Konu TKT-1']) assert.equal(stored.includes(Buffer.from(secret)), false, secret);
    assert.equal(a1.tickets.size, 1, 'nothing is deleted on the phone');
  });

  await test('H03 only the Global Admin who asked can download; others get nothing', async () => {
    const key = [...r2.keys()][0];
    const get = (dev: any, p: string) => on(dev, async () => (await phone.signedApiFetch(p, { skipEtagCache: true })) as any);
    const part = `/api/harvest/part?job_id=${job}&from=${a1.identity.blindId}&index=0`;
    for (const d of [a1, a2, u1, gaA, founder]) assert.equal((await get(d, part)).status, 404, d.label);
    assert.equal((await get(a2, `/api/relay/attachment/${encodeURIComponent(key)}`)).status, 404, 'not through the attachment route');
    await call(a2, '/api/relay/cleanup-chunks', { r2_keys: [key] });
    assert.ok(r2.has(key));
    assert.equal((await call(a2, '/api/harvest/ack', { job_id: job, from: a1.identity.blindId })).status, 404);
  });

  await test('H04 the Global Admin collects into a new SQLite database: one copy of each ticket, the newest state, whole files', async () => {
    await wakePhone(a2);
    await wakePhone(u1);
    assert.equal(sql('SELECT COUNT(*) n FROM whitedesk_harvest_targets WHERE status = ?', 'waiting')[0].n, 0);
    await wakePhone(gaH); // the signal of the first package is enough
    assert.equal(r2.size, 0, 'R2 is empty after collecting');
    const { tickets, batch } = await on(gaH, () => phone.fdhQueryService.loadLocalHarvest(job)) as any;
    assert.deepEqual(tickets.map((t: any) => t.id).sort(), ['TKT-1', 'TKT-OWN'], 'other enterprises stay out');
    const t1 = tickets.find((t: any) => t.id === 'TKT-1');
    assert.equal(t1.status, 'closed');
    assert.deepEqual(t1.messages.map((m: any) => m.id), ['m1', 'm2', 'm3']);
    assert.equal(t1.messages[1].isInternal, true);
    assert.equal(batch.totalAttachments, 1);
    assert.equal(t1.messages[1].attachments[0].size, big.length);
    const db = await phone.HarvestDb.open(job);
    const file = await db.writeAttachment('m2#0', (b: Uint8Array) => Buffer.from(b).toString('base64'));
    assert.ok(fs.readFileSync(fileOf(file)).equals(Buffer.from(big)), 'file is byte for byte the same');
    assert.equal(await on(gaH, () => H.findOpenHarvest()), null, 'finished');
  });

  await test('H05 the stored file is a real, encrypted SQLite database; the shared copy is readable everywhere', async () => {
    const raw = fs.readFileSync(fileOf(`doc/vaults/harvest/${job}.db`));
    assert.equal(raw.subarray(0, 15).toString(), 'SQLite format 3');
    for (const secret of ['gizli metin', 'Konu TKT-1', 'plan.pdf']) assert.equal(raw.includes(Buffer.from(secret)), false, secret);
    const copy = new DatabaseSync(fileOf(await (await phone.HarvestDb.open(job)).exportCopy()));
    assert.equal((copy.prepare("SELECT content c FROM fdh_messages WHERE id = 'm1'").get() as any).c, 'merhaba, gizli metin');
    const parts = copy.prepare("SELECT content c FROM fdh_attachment_parts WHERE attachment_id = 'm2#0' ORDER BY part_index").all() as any[];
    assert.ok(Buffer.concat(parts.map((p) => Buffer.from(p.c))).equals(Buffer.from(big)));
    copy.close();
  });

  await test('H06 the server refuses everybody without the authority, also a Founder inside a customer enterprise', async () => {
    const order = (dev: any, ent: string, over: any = {}) => {
      const directive = JSON.stringify({ v: 1, jobId: `fdh_test_${crypto.randomBytes(6).toString('hex')}`, enterpriseId: ent, initiator: dev.identity.blindId, roles: ['admin'], unitId: null, appId: null, people: null, createdAt: Date.now(), ...over });
      return { directive, signature: wdCrypto.signUtf8WithP256(directive, dev.identity.privHex) };
    };
    const send = async (dev: any, b: any) => (await call(dev, '/api/harvest/start', b)).status;
    assert.equal(await send(a1, order(a1, 'ent_b')), 403, 'admin');
    assert.equal(await send(u1, order(u1, 'ent_b')), 403, 'user');
    assert.equal(await send(gaH, order(gaH, 'ent_a')), 403, 'another enterprise');
    assert.equal(await send(founder, order(founder, 'ent_b')), 403, 'founder');
    assert.equal(await send(gaH, order(a1, 'ent_b')), 400, 'order of somebody else');
    assert.equal(await send(gaH, { ...order(gaH, 'ent_b'), signature: order(gaH, 'ent_b').signature }), 400, 'signature of another order');
  });

  await test('H07 a phone refuses a changed or forged order and uploads nothing', async () => {
    const r = await startAll();
    const set = (d: string) => d1.raw.prepare('UPDATE whitedesk_harvest_jobs SET directive = ? WHERE job_id = ?').run(d, r.jobId);
    const real = sql('SELECT directive d FROM whitedesk_harvest_jobs WHERE job_id = ?', r.jobId)[0].d;
    set(real.replace('"ent_b"', '"ent_a"'));
    await wakePhone(a2);
    assert.equal(r2.size, 0);
    set(real);
    d1.raw.prepare('UPDATE whitedesk_harvest_jobs SET initiator_pub_key = ? WHERE job_id = ?').run(a1.identity.pubHex, r.jobId);
    await wakePhone(a2);
    assert.equal(r2.size, 0);
    d1.raw.exec(`DELETE FROM whitedesk_harvest_targets WHERE job_id = '${r.jobId}'; DELETE FROM whitedesk_harvest_jobs WHERE job_id = '${r.jobId}'`);
  });

  await test('H08 a damaged or lost package is never confirmed; the phone is asked again and delivers', async () => {
    const r = await startAll();
    await wakePhone(a2);
    r2.delete([...r2.keys()][0]);
    pushes.length = 0;
    let p = await on(gaH, () => H.collect(r.jobId)) as any;
    assert.equal(p.collected, 0);
    assert.deepEqual(pushedTo(), ['a2'], 'asked again');
    await wakePhone(a2);
    p = await on(gaH, () => H.collect(r.jobId)) as any;
    assert.equal(p.collected, 1);
    assert.equal(p.waiting, 2, 'the others are shown as missing');
    d1.raw.exec(`UPDATE whitedesk_harvest_jobs SET expires_at = 1 WHERE job_id = '${r.jobId}'`);
    await wakePhone(a1);
    assert.equal(r2.size, 0, 'expired order is not answered');
    r2.set(`harvest/${r.jobId}/x/0000.enc`, new Uint8Array(1));
    await worker.scheduled({}, env);
    assert.equal(r2.size, 0, 'hourly cleaning');
    assert.equal(sql('SELECT COUNT(*) n FROM whitedesk_harvest_jobs WHERE job_id = ?', r.jobId)[0].n, 0);
  });

  await test('H09 a lost connection: the upload continues where it stopped', async () => {
    for (let i = 0; i < 4; i++) {
      put(a1, `TKT-Z${i}`, 1);
      say(a1, `TKT-Z${i}`, `z${i}`, 'x', { attachments: [{ name: 'f.bin', type: '', data: pack.uri }] });
    }
    const r = await startAll();
    const real = globalThis.fetch;
    let uploads = 0;
    globalThis.fetch = (async (u: any, init: any) => {
      if (String(u).includes('/harvest/part') && init?.method === 'POST' && ++uploads >= 9 && uploads < 99) throw new Error('offline');
      return real(u, init);
    }) as any;
    await wakePhone(a1);
    assert.equal(sql("SELECT status s FROM whitedesk_harvest_targets WHERE job_id = ? AND blind_id = ?", r.jobId, a1.identity.blindId)[0].s, 'waiting');
    uploads = 100;
    await on(a1, () => phone.harvestWork.resumeHarvestWork()); // next app start, without a new signal
    globalThis.fetch = real;
    const whole = sql('SELECT parts n FROM whitedesk_harvest_targets WHERE job_id = ? AND blind_id = ?', r.jobId, a1.identity.blindId)[0].n;
    assert.ok(uploads - 100 < whole, `${uploads - 100} of ${whole} parts`);
    await on(gaH, () => H.collect(r.jobId));
    const db = await phone.HarvestDb.open(r.jobId);
    for (const id of ['m2#0', 'z0#0', 'z1#0', 'z2#0', 'z3#0']) {
      const f = await db.writeAttachment(id, (b: Uint8Array) => Buffer.from(b).toString('base64'));
      assert.ok(fs.readFileSync(fileOf(f)).equals(Buffer.from(big)), id);
    }
  });

  await test('H10 removing an admin requests the last harvest first; the phone delivers after losing the role', async () => {
    d1.raw.exec('DELETE FROM whitedesk_harvest_targets');
    pushes.length = 0;
    assert.equal(await on(gaH, () => phone.helpDeskStationService.removeAdmin(a2.identity.blindId, 'Operatör 2')), true);
    assert.equal(sql('SELECT COUNT(*) n FROM whitedesk_admins WHERE white_id = ?', a2.identity.blindId)[0].n, 0);
    assert.ok(pushedTo().includes('a2'));
    await wakePhone(a2);
    assert.equal(a2.store.get('inwhite_helpdesk_admin_role'), 'none');
    await wakePhone(gaH);
    const last = (await on(gaH, () => phone.fdhQueryService.listHarvests()) as any[])[0];
    assert.equal(last.personAlias, 'Operatör 2');
    assert.equal(last.totals.tickets, 1);
    assert.ok(last.finishedAt);
    assert.equal(r2.size, 0);
  });

  Date.now = realNow;

  log(`\nTicket Routing Result: ${total - failed}/${total} passed.\n`);
  for (const db of openDbs) try { db.close(); } catch {}
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('routing suite crashed:', e);
  process.exit(1);
});
