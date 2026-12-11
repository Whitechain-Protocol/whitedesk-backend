/**
 * WhiteDesk Automated Security Regression Suite (`npm run test:security`)
 * ---------------------------------------------------------------------------
 * Bundles the real Cloudflare Worker (`cloudflare-worker/src/index.ts`) and
 * `wdEnvelopeCrypto.ts` via `esbuild` and executes end-to-end offline tests
 * against a faithful in-memory `node:sqlite` D1 shim + R2 mock.
 *
 * Covers OWASP API Security Top 10, OWASP MASVS Cryptographic Integrity,
 * Replay Protection, IDOR/BOLA, Rate Limiting, Payload Limits, SQL Injection
 * parameterization, Unified Server-Only Codes, and K4 Remote Desktop Signing.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'whitedesk-sec-test-'));

async function loadEsbuild(): Promise<any> {
  const candidates = [
    path.join(ROOT, 'cloudflare-worker', 'node_modules', 'esbuild', 'lib', 'main.js'),
    path.join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return await import(pathToFileURL(p).href);
    }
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
      const s = db.prepare(this.sql);
      const res = s.run(...this.binds);
      return { success: true, meta: { changes: Number(res.changes || 0) } };
    }
    async run() {
      return this._runSync();
    }
    async first(col?: string) {
      const s = db.prepare(this.sql);
      const row = s.get(...this.binds) as Record<string, any> | undefined;
      if (!row) return null;
      return col ? row[col] : { ...row };
    }
    async all() {
      const s = db.prepare(this.sql);
      const rows = s.all(...this.binds) as Array<Record<string, any>>;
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

function createR2Mock() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    async put(key: string, val: any) {
      const buf = val instanceof Uint8Array ? val : new Uint8Array(await new Response(val).arrayBuffer());
      store.set(key, buf);
    },
    async get(key: string) {
      const buf = store.get(key);
      if (!buf) return null;
      return {
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
        httpMetadata: { contentType: 'application/octet-stream' },
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

async function runSuite() {
  const esbuild = await loadEsbuild();
  const workerOut = path.join(TMP_DIR, '_worker.mjs');
  const cryptoOut = path.join(TMP_DIR, '_wdcrypto.mjs');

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

  const workerMod = await import(pathToFileURL(workerOut).href);
  const wdCrypto = await import(pathToFileURL(cryptoOut).href);
  const { p256 } = await import(pathToFileURL(path.join(ROOT, 'node_modules', '@noble', 'curves', 'nist.js')).href);
  const worker = workerMod.default;

  wdCrypto.registerSecureRandomProvider((len: number) => new Uint8Array(crypto.randomBytes(len)));

  function makeIdentity() {
    const privBytes = crypto.randomBytes(32);
    const privHex = privBytes.toString('hex');
    const pubHex = Buffer.from(p256.getPublicKey(privBytes, true)).toString('hex');
    const blindId = wdCrypto.computeBlindIdFromPublicKey(pubHex);
    return { privHex, pubHex, blindId };
  }

  const ADMIN_SECRET = 'ci_ephemeral_admin_secret_' + crypto.randomBytes(16).toString('hex');
  const wrapKeyPair = makeIdentity();
  const schemaSql = fs.readFileSync(path.join(ROOT, 'cloudflare-worker', 'schema.sql'), 'utf8');
  const d1 = createD1Mock(schemaSql);
  const r2 = createR2Mock();

  const env = {
    DB: d1,
    BUCKET: r2,
    WDRUN_ADMIN_SECRET: ADMIN_SECRET,
    WDRUN_CODE_PUBKEY: wrapKeyPair.pubHex,
  };

  async function callWorker(
    method: string,
    pathAndQuery: string,
    opts: {
      body?: any;
      rawBody?: string;
      identity?: { privHex: string; pubHex: string; blindId: string } | null;
      adminSecret?: string | null;
      customHeaders?: Record<string, string>;
      timestampMs?: number;
      nonceHex?: string;
    } = {}
  ) {
    const url = `https://api.whitedesk.one${pathAndQuery}`;
    const bodyStr =
      opts.rawBody !== undefined
        ? opts.rawBody
        : opts.body !== undefined && opts.body !== null
        ? JSON.stringify(opts.body)
        : '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (bodyStr && method !== 'GET' && method !== 'HEAD') headers['Content-Type'] = 'application/json';
    if (opts.adminSecret) headers['X-Admin-Secret'] = opts.adminSecret;
    if (opts.identity) {
      const signed = wdCrypto.createSignedRequestHeaders({
        method,
        urlOrPath: pathAndQuery,
        body: bodyStr,
        privateKeyHex: opts.identity.privHex,
        publicKeyHex: opts.identity.pubHex,
        timestampMs: opts.timestampMs,
        nonceHex: opts.nonceHex,
      });
      Object.assign(headers, signed);
    }
    if (opts.customHeaders) Object.assign(headers, opts.customHeaders);

    const req = new Request(url, {
      method,
      headers,
      ...(method !== 'GET' && method !== 'HEAD' && bodyStr ? { body: bodyStr } : {}),
    });
    const res = await worker.fetch(req, env, { waitUntil: () => {} });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text };
  }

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

  console.log('\n=== WhiteDesk Automated Security Test Suite (OWASP API + MASVS + E2EE) ===\n');

  const founder = makeIdentity();
  const gaA1 = makeIdentity();
  const gaA2 = makeIdentity();
  const adminA1 = makeIdentity();
  const adminA2 = makeIdentity();
  const userA = makeIdentity();
  const gaB = makeIdentity();
  const stranger = makeIdentity();

  d1.raw.exec(`
    INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, org_pub, is_founder_enterprise, created_at)
    VALUES
      ('blind_thewhite_root', 'TheWhite Enterprises', '', 1, ${Date.now()}),
      ('ent_tenant_a', 'Tenant A Corp', '', 0, ${Date.now()}),
      ('ent_tenant_b', 'Tenant B Corp', '', 0, ${Date.now()});
  `);

  // 1. Unauthorized & Unsigned Requests (401/403/404)
  await test('S01: /api/d1/query permanently disabled -> 404', async () => {
    const r = await callWorker('POST', '/api/d1/query', { body: { query: 'SELECT 1' } });
    assert.equal(r.status, 404);
  });

  await test('S02: Unsigned requests to protected user/admin/system endpoints -> 401', async () => {
    const endpoints: Array<[string, string, any?]> = [
      ['GET', '/api/auth/me'],
      ['GET', '/api/relay/inbox?all=true'],
      ['GET', '/api/station/admins?enterprise_blind_id=ent_tenant_a'],
      ['GET', '/api/tenant/limits?enterprise_blind_id=ent_tenant_a'],
      ['POST', '/audit/log', { module: 'relay', event_code: 'TEST' }],
      ['GET', '/status?whiteId=' + userA.blindId],
      ['POST', '/api/sql', { query: 'SELECT 1' }],
    ];
    for (const [m, p, b] of endpoints) {
      const r = await callWorker(m, p, { body: b });
      assert.equal(r.status, 401, `Expected 401 for unsigned ${m} ${p}, got ${r.status}`);
    }
  });

  // 2. Signature Tampering & Replay Attack Protection
  await test('S03: Tampered signature is rejected -> 401', async () => {
    const r = await callWorker('GET', '/api/auth/me', {
      identity: userA,
      customHeaders: { 'X-WD-Signature': 'f'.repeat(128) },
    });
    assert.equal(r.status, 401);
  });

  await test('S04: Expired timestamp (>5 min skew) is rejected -> 401', async () => {
    const expiredTs = Date.now() - 10 * 60 * 1000;
    const r = await callWorker('GET', '/api/auth/me', { identity: userA, timestampMs: expiredTs });
    assert.equal(r.status, 401);
  });

  await test('S05: Exact nonce replay attack is rejected -> 401', async () => {
    const fixedNonce = crypto.randomBytes(16).toString('hex');
    const fixedTs = Date.now();
    const first = await callWorker('GET', '/api/auth/me', {
      identity: userA,
      timestampMs: fixedTs,
      nonceHex: fixedNonce,
    });
    assert.equal(first.status, 200);
    const replay = await callWorker('GET', '/api/auth/me', {
      identity: userA,
      timestampMs: fixedTs,
      nonceHex: fixedNonce,
    });
    assert.equal(replay.status, 401);
  });

  // 3. Provision Founder, GA-A, GA-B, User-A via Unified Server-Only Codes
  await test('S06: Unified Founder/GA/User code lifecycle (zero plaintext in D1, WD1 wdrun unseal)', async () => {
    const fCr = await callWorker('POST', '/api/codes/create', {
      adminSecret: ADMIN_SECRET,
      body: { type: 'founder', wdrun_wrap_pubkey: wrapKeyPair.pubHex },
    });
    assert.equal(fCr.status, 200);
    const fCode = fCr.json.rawCode;
    assert.match(fCode, /^tw_founder_[0-9a-f]{48}$/);

    const dbRow = d1.raw.prepare('SELECT hash, wdrun_sealed_code FROM whitedesk_recovery_hashes LIMIT 1').get() as any;
    assert.ok(dbRow.hash.startsWith('sha256:'));
    assert.equal(wdCrypto.openTextWithPrivateKey(wrapKeyPair.privHex, dbRow.wdrun_sealed_code), fCode);

    assert.equal((await callWorker('POST', '/api/codes/claim', { identity: founder, body: { code: fCode } })).status, 200);

    const gaACode = (await callWorker('POST', '/api/codes/create', {
      identity: founder,
      body: { type: 'global_admin', enterprise_blind_id: 'ent_tenant_a' },
    })).json.rawCode;
    assert.equal((await callWorker('POST', '/api/codes/claim', { identity: gaA1, body: { code: gaACode } })).status, 200);

    const gaBCode = (await callWorker('POST', '/api/codes/create', {
      identity: founder,
      body: { type: 'global_admin', enterprise_blind_id: 'ent_tenant_b' },
    })).json.rawCode;
    assert.equal((await callWorker('POST', '/api/codes/claim', { identity: gaB, body: { code: gaBCode } })).status, 200);

    const uACode = (await callWorker('POST', '/api/codes/create', {
      identity: gaA1,
      body: { type: 'user', enterprise_blind_id: 'ent_tenant_a', max_uses: 1 },
    })).json.rawCode;
    assert.equal((await callWorker('POST', '/api/codes/claim', { identity: userA, body: { code: uACode } })).status, 200);
  });

  // 4. IDOR / BOLA Cross-Tenant & Cross-User Blocking
  await test('S07: Cross-tenant IDOR blocked on admins, orgs, limits, and status -> 403', async () => {
    assert.equal(
      (await callWorker('GET', '/api/station/admins?enterprise_blind_id=ent_tenant_b', { identity: gaA1 })).status,
      403
    );
    assert.equal(
      (await callWorker('GET', '/api/station/orgs?enterprise_blind_id=ent_tenant_b', { identity: gaA1 })).status,
      403
    );
    assert.equal(
      (await callWorker('GET', '/api/tenant/limits?enterprise_blind_id=ent_tenant_b', { identity: userA })).status,
      403
    );
    assert.equal(
      (await callWorker('GET', '/status?whiteId=' + gaB.blindId, { identity: userA })).status,
      403
    );
  });

  // 5. Payload Size Cap (413), Invalid JSON (400), SQL Injection Safety, Rate Limit (429)
  await test('S08: Oversized JSON payload (>1 MB) rejected -> 413', async () => {
    const huge = JSON.stringify({ code: 'a'.repeat(1_100_000) });
    const r = await callWorker('POST', '/api/codes/claim', { identity: stranger, rawBody: huge });
    assert.equal(r.status, 413);
  });

  await test('S09: Malformed JSON body rejected -> 400', async () => {
    const r = await callWorker('POST', '/api/codes/claim', { identity: stranger, rawBody: '{not_valid_json' });
    assert.equal(r.status, 400);
  });

  await test('S10: SQL injection payloads safely parameterized without error or privilege escalation', async () => {
    const sqli = "' OR '1'='1'; DROP TABLE whitedesk_admins; --";
    const r = await callWorker('POST', '/api/codes/claim', { identity: stranger, body: { code: sqli } });
    assert.ok(r.status >= 400 && r.status < 500);
    const adminsStillExist = d1.raw.prepare('SELECT COUNT(*) as cnt FROM whitedesk_admins').get() as any;
    assert.ok(Number(adminsStillExist.cnt) >= 3);
  });

  await test('S11: Brute-force /api/codes/claim rate limit enforces 429 Too Many Requests', async () => {
    const bruteUser = makeIdentity();
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await callWorker('POST', '/api/codes/claim', {
        identity: bruteUser,
        body: { code: 'adm_oper_' + String(i).padStart(48, '0') },
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 rate limit on repeated claim attempts');
  });

  // 6. Authority Invariants (Y1, Y2, O6, O7, O8, O9, Y5)
  await test('S12: Stranger heartbeat (Y1) and /dispatch-action (Y2) rejected -> 403', async () => {
    assert.equal(
      (await callWorker('POST', '/api/roster/heartbeat', { identity: stranger, body: { enterprise_blind_id: 'ent_tenant_a' } })).status,
      403
    );
    assert.equal(
      (await callWorker('POST', '/dispatch-action?tenant=ent_tenant_a', {
        identity: stranger,
        body: { action: 'REVOKE', targetWhiteId: gaA1.blindId, tenantBlindId: 'ent_tenant_a' },
      })).status,
      403
    );
  });

  await test('S13: Role downgrade blocked (O6) + Concurrent double-claim race (O8) + Prereg isolation (O9)', async () => {
    const cr = await callWorker('POST', '/api/codes/create', {
      identity: gaA1,
      body: { type: 'admin', enterprise_blind_id: 'ent_tenant_a', invited_alias: 'Saturn-1' },
    });
    assert.equal(cr.status, 200);
    const admCode = cr.json.rawCode;

    // O6: Founder cannot downgrade via admin code and code is NOT consumed
    const downgrade = await callWorker('POST', '/api/codes/claim', { identity: founder, body: { code: admCode } });
    assert.equal(downgrade.status, 409);

    // O9: Unclaimed invite is in preregistrations, NOT in active whitedesk_admins
    const preCount = (d1.raw.prepare('SELECT COUNT(*) as c FROM whitedesk_admin_preregistrations').get() as any).c;
    assert.equal(preCount, 1);

    // O8: Concurrent claim race -> exactly ONE succeeds
    const [r1, r2] = await Promise.all([
      callWorker('POST', '/api/codes/claim', { identity: adminA1, body: { code: admCode } }),
      callWorker('POST', '/api/codes/claim', { identity: adminA2, body: { code: admCode } }),
    ]);
    const sorted = [r1.status, r2.status].sort();
    assert.equal(sorted[0], 200);
    assert.ok(sorted[1] >= 400);
    if (r2.status === 200) Object.assign(adminA1, adminA2);
  });

  await test('S14: Global Admin rotation deletes old GA & flags needs_reencrypt_for (O7/Y7)', async () => {
    const envMsg = wdCrypto.sealSignedRelayMessage({
      ticketId: 'TKT-ROT99',
      msgId: 'msg_rot_99',
      senderPrivateKeyHex: userA.privHex,
      senderPublicKeyHex: userA.pubHex,
      recipientBlindId: gaA1.blindId,
      recipientPublicKeyHex: gaA1.pubHex,
      body: JSON.stringify({ type: 'ticket_reply', message: 'Pre-rotation encrypted message' }),
    });
    assert.equal(
      (await callWorker('POST', '/api/relay/send', {
        identity: userA,
        body: { ticket_id: 'TKT-ROT99', recipient_blind_id: gaA1.blindId, enterprise_blind_id: 'ent_tenant_a', encrypted_payload: envMsg },
      })).status,
      200
    );

    const gaA2Code = (await callWorker('POST', '/api/codes/create', {
      identity: founder,
      body: { type: 'global_admin', enterprise_blind_id: 'ent_tenant_a' },
    })).json.rawCode;
    assert.equal((await callWorker('POST', '/api/codes/claim', { identity: gaA2, body: { code: gaA2Code } })).status, 200);

    assert.equal(d1.raw.prepare('SELECT * FROM whitedesk_admins WHERE white_id = ?').get(gaA1.blindId), undefined);
    const me = await callWorker('GET', '/api/auth/me', { identity: userA });
    assert.ok(me.json.reencrypt_requests.some((x: any) => x.needs_reencrypt_for === gaA2.blindId));
  });

  await test('S15: Revoked admin loses role & old wd_prof_ passkey is invalidated (Y5)', async () => {
    const prof = await callWorker('POST', '/api/codes/profile', { identity: adminA1 });
    assert.equal(prof.status, 200);
    const profCode = prof.json.passkey;

    assert.equal(
      (await callWorker('POST', '/api/station/admins', {
        identity: gaA2,
        body: { action: 'remove', target_blind_id: adminA1.blindId, enterprise_blind_id: 'ent_tenant_a' },
      })).status,
      200
    );
    const me = await callWorker('GET', '/api/auth/me', { identity: adminA1 });
    assert.equal(me.json.role, 'none');
    const retry = await callWorker('POST', '/api/codes/claim', { identity: adminA1, body: { code: profCode } });
    assert.ok(retry.status >= 400);
  });

  // 7. Cryptographic Vault / Backup Integrity & Tamper Detection (MASVS-CRYPTO)
  await test('S16: WD1 / WD1M / WDA1 integrity rejects wrong key and tampered IV/ciphertext/tag', async () => {
    const secretPayload = JSON.stringify({ type: 'vault_backup', tickets: [{ id: 'TKT-1', secret: 'alpha' }] });
    const sealed = wdCrypto.sealSignedRelayMessage({
      ticketId: 'TKT-1',
      msgId: 'msg_int_1',
      senderPrivateKeyHex: userA.privHex,
      senderPublicKeyHex: userA.pubHex,
      recipientBlindId: gaA2.blindId,
      recipientPublicKeyHex: gaA2.pubHex,
      body: secretPayload,
    });

    // Valid decrypt succeeds
    const valid = wdCrypto.openAndVerifySignedRelayMessage({
      ownBlindId: gaA2.blindId,
      ownPrivateKeyHex: gaA2.privHex,
      envelope: sealed,
      expectedTicketId: 'TKT-1',
    });
    assert.ok(valid !== null && valid.body === secretPayload);

    // Wrong private key fails
    assert.equal(
      wdCrypto.openAndVerifySignedRelayMessage({
        ownBlindId: stranger.blindId,
        ownPrivateKeyHex: stranger.privHex,
        envelope: sealed,
        expectedTicketId: 'TKT-1',
      }),
      null
    );

    // Tampered ciphertext byte fails AES-GCM auth tag
    const hexBody = sealed.slice(4);
    const lastChar = hexBody.endsWith('0') ? '1' : '0';
    const tampered = 'WD1:' + hexBody.slice(0, -1) + lastChar;
    assert.equal(
      wdCrypto.openAndVerifySignedRelayMessage({
        ownBlindId: gaA2.blindId,
        ownPrivateKeyHex: gaA2.privHex,
        envelope: tampered,
        expectedTicketId: 'TKT-1',
      }),
      null
    );

    // WDA1 binary attachment tamper (flipped IV byte & flipped ciphertext byte)
    const rawFile = new Uint8Array(Buffer.from('EncryptedVaultBackupBlob_2026'));
    const fileKey = wdCrypto.csprngHex(32);
    const encFile = wdCrypto.encryptAttachmentBytesWithFileKey(rawFile, fileKey);
    assert.deepEqual(wdCrypto.decryptAttachmentBytesWithFileKey(encFile, fileKey), rawFile);

    const flippedIv = new Uint8Array(encFile);
    flippedIv[6] ^= 0xff;
    assert.equal(wdCrypto.decryptAttachmentBytesWithFileKey(flippedIv, fileKey), null);

    const flippedCt = new Uint8Array(encFile);
    flippedCt[flippedCt.length - 1] ^= 0x01;
    assert.equal(wdCrypto.decryptAttachmentBytesWithFileKey(flippedCt, fileKey), null);
  });

  await test('S17: Plaintext relay rejected (400) & K4 Remote Desktop rejects unsigned/stranger/replay', async () => {
    const plainRes = await callWorker('POST', '/api/relay/send', {
      identity: userA,
      body: { ticket_id: 'TKT-PLAIN', recipient_blind_id: gaA2.blindId, encrypted_payload: '{"plain":true}' },
    });
    assert.equal(plainRes.status, 400);

    const validRd = wdCrypto.signRemoteDesktopPacket(
      { type: 'rd_input', action: 'tap', x: 0.4, y: 0.6, ticketId: 'TKT-RD1', sessionId: 's1', seq: 1, timestamp: Date.now() },
      gaA2.privHex
    );
    assert.equal(wdCrypto.verifyRemoteDesktopPacket(validRd, 'TKT-RD1', gaA2.blindId, null, 0), true);
    assert.equal(wdCrypto.verifyRemoteDesktopPacket(validRd, 'TKT-RD1', gaA2.blindId, null, 1), false);
    assert.equal(
      wdCrypto.verifyRemoteDesktopPacket(
        { type: 'rd_input', action: 'tap', x: 0.4, y: 0.6, ticketId: 'TKT-RD1', seq: 2, timestamp: Date.now() },
        'TKT-RD1',
        gaA2.blindId,
        null,
        1
      ),
      false
    );
  });

  await test('S18: wdrun + Mobile Provisioning admin hash/QR parity, org_pub sync-binding, same-tenant routing & GA->Root routing', async () => {
    const entA = 'ent_tenant_a';
    const tenantAOrgPub = '02' + 'ab'.repeat(32);
    d1.raw.prepare(`UPDATE whitedesk_enterprises SET org_pub = ? WHERE enterprise_blind_id = ?`).run(tenantAOrgPub, entA);

    // 1. wdrun (Founder) generates admin operator code for Tenant A -> Admin claims it
    const wdAdmin = makeIdentity();
    const wdCodeRes = await callWorker('POST', '/api/codes/create', {
      identity: founder,
      body: { type: 'admin', enterprise_blind_id: entA, unit_id: 'default' },
    });
    assert.equal(wdCodeRes.status, 200);
    assert.ok(String(wdCodeRes.json?.code || '').startsWith('adm_oper_'));
    const wdClaim = await callWorker('POST', '/api/codes/claim', {
      identity: wdAdmin,
      body: { code: wdCodeRes.json.code, alias: 'WDRunAdmin' },
    });
    assert.equal(wdClaim.status, 200);
    assert.equal(wdClaim.json?.role, 'admin');
    assert.equal(wdClaim.json?.enterprise_blind_id || wdClaim.json?.enterprise_blind_id, entA);

    // 2. Mobile Provisioning Desk (Tenant A Global Admin gaA2) generates admin operator code -> Admin claims it
    const mobAdmin = makeIdentity();
    const mobCodeRes = await callWorker('POST', '/api/codes/create', {
      identity: gaA2,
      body: { type: 'admin', enterprise_blind_id: entA, unit_id: 'default' },
    });
    assert.equal(mobCodeRes.status, 200);
    assert.ok(String(mobCodeRes.json?.code || '').startsWith('adm_oper_'));
    const mobClaim = await callWorker('POST', '/api/codes/claim', {
      identity: mobAdmin,
      body: { code: mobCodeRes.json.code, alias: 'MobileProvAdmin' },
    });
    assert.equal(mobClaim.status, 200);
    assert.equal(mobClaim.json?.role, 'admin');
    assert.equal(mobClaim.json?.enterprise_blind_id || mobClaim.json?.enterprise_blind_id, entA);

    // 3. Stranger without Tenant A org_pub cannot self-bind via /api/users/sync-binding (403)
    const strangerSync = await callWorker('POST', '/api/users/sync-binding', {
      identity: stranger,
      body: { enterprise_blind_id: entA, org_pub: 'deadbeef' },
    });
    assert.equal(strangerSync.status, 403);

    // 4. Legacy Tenant A user missing whitedesk_user_bindings self-heals with Tenant A org_pub -> allocates Tenant A admin -> E2EE ticket delivered!
    const entRow = d1.raw.prepare(`SELECT org_pub FROM whitedesk_enterprises WHERE enterprise_blind_id = ?`).get(entA) as any;
    assert.ok(entRow?.org_pub);
    const legacyUserA = makeIdentity();
    const syncOk = await callWorker('POST', '/api/users/sync-binding', {
      identity: legacyUserA,
      body: { enterprise_blind_id: entA, org_pub: entRow.org_pub, unit_id: 'default' },
    });
    assert.equal(syncOk.status, 200);

    const allocUserRes = await callWorker('POST', '/api/tickets/allocate', {
      identity: legacyUserA,
      body: { enterprise_blind_id: entA, unit_id: 'default', category: 'general' },
    });
    assert.equal(allocUserRes.status, 200);
    const assignedId = String(allocUserRes.json?.assigned_admin_blind_id || '');
    const assignedPub = String(allocUserRes.json?.assigned_admin_pub_key || '');
    assert.ok([gaA2.blindId, wdAdmin.blindId, mobAdmin.blindId].includes(assignedId));
    assert.equal(wdCrypto.computeBlindIdFromPublicKey(assignedPub), assignedId);

    const userTicketPlain = JSON.stringify({ type: 'ticket_header', subject: 'Tenant User Ticket', text: 'Hello Tenant Admin' });
    const userTicketEnv = wdCrypto.sealSignedRelayMessage({
      ticketId: 'TKT-USER-E2E',
      senderBlindId: legacyUserA.blindId,
      senderPrivateKeyHex: legacyUserA.privHex,
      senderPublicKeyHex: legacyUserA.pubHex,
      recipientBlindId: assignedId,
      recipientPublicKeyHex: assignedPub,
      body: userTicketPlain,
    });
    const relayUserRes = await callWorker('POST', '/api/relay/send', {
      identity: legacyUserA,
      body: {
        ticket_id: 'TKT-USER-E2E',
        recipient_blind_id: assignedId,
        enterprise_blind_id: entA,
        sender_blind_id: legacyUserA.blindId,
        encrypted_payload: userTicketEnv,
      },
    });
    assert.equal(relayUserRes.status, 200);

    const assignedIdentity = assignedId === wdAdmin.blindId ? wdAdmin : assignedId === mobAdmin.blindId ? mobAdmin : gaA2;
    const inboxRes = await callWorker('GET', `/api/relay/inbox?recipient_blind_id=${encodeURIComponent(assignedId)}`, {
      identity: assignedIdentity,
    });
    assert.equal(inboxRes.status, 200);
    const delivered = (inboxRes.json?.messages || []).find((m: any) => m.ticket_id === 'TKT-USER-E2E');
    assert.ok(delivered);
    const dec = wdCrypto.openAndVerifySignedRelayMessage({
      ownBlindId: assignedIdentity.blindId,
      ownPrivateKeyHex: assignedIdentity.privHex,
      envelope: delivered.encrypted_payload,
      expectedTicketId: 'TKT-USER-E2E',
    });
    assert.equal(dec?.body, userTicketPlain);

    // 5. Tenant A Global Admin creates Root Support ticket -> routed to Genesis Root (TheWhite Enterprises) active lowest-counter admin!
    // The Founder takes tickets only after turning himself on
    await callWorker('POST', '/api/roster/heartbeat', { identity: founder, body: { is_active: 1 } });
    const rootAlloc = await callWorker('POST', '/api/tickets/allocate', {
      identity: gaA2,
      body: { enterprise_blind_id: entA, root_support: true, category: 'root_support' },
    });
    assert.equal(rootAlloc.status, 200);
    assert.equal(rootAlloc.json?.assigned_admin_blind_id, founder.blindId);
    assert.equal(wdCrypto.computeBlindIdFromPublicKey(rootAlloc.json?.assigned_admin_pub_key), founder.blindId);

    const rootTicketPlain = JSON.stringify({ type: 'ticket_header', subject: 'GA Root Support', text: 'Need platform help' });
    const rootTicketEnv = wdCrypto.sealSignedRelayMessage({
      ticketId: 'TKT-ROOT-E2E',
      senderBlindId: gaA2.blindId,
      senderPrivateKeyHex: gaA2.privHex,
      senderPublicKeyHex: gaA2.pubHex,
      recipientBlindId: founder.blindId,
      recipientPublicKeyHex: rootAlloc.json.assigned_admin_pub_key,
      body: rootTicketPlain,
    });
    const relayRootRes = await callWorker('POST', '/api/relay/send', {
      identity: gaA2,
      body: {
        ticket_id: 'TKT-ROOT-E2E',
        recipient_blind_id: founder.blindId,
        enterprise_blind_id: rootAlloc.json.target_enterprise_blind_id,
        sender_blind_id: gaA2.blindId,
        encrypted_payload: rootTicketEnv,
      },
    });
    assert.equal(relayRootRes.status, 200);
    const founderInbox = await callWorker('GET', `/api/relay/inbox?recipient_blind_id=${encodeURIComponent(founder.blindId)}`, {
      identity: founder,
    });
    assert.equal(founderInbox.status, 200);
    const deliveredRoot = (founderInbox.json?.messages || []).find((m: any) => m.ticket_id === 'TKT-ROOT-E2E');
    assert.ok(deliveredRoot);
    const decRoot = wdCrypto.openAndVerifySignedRelayMessage({
      ownBlindId: founder.blindId,
      ownPrivateKeyHex: founder.privHex,
      envelope: deliveredRoot.encrypted_payload,
      expectedTicketId: 'TKT-ROOT-E2E',
    });
    assert.equal(decRoot?.body, rootTicketPlain);
  });

  // ---- Enterprise isolation (project_plans/agent/01, I2-I8) ----
  const entIsoA = 'ent_tenant_a';
  const entIsoB = 'ent_iso_b';
  d1.raw
    .prepare(`INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, org_pub, is_founder_enterprise, created_at) VALUES (?, 'TheWhite Sahte', '', 0, 1)`)
    .run(entIsoB);
  const isoMember = async (type: string, ent: string) => {
    const who = makeIdentity();
    const made = await callWorker('POST', '/api/codes/create', { adminSecret: ADMIN_SECRET, body: { type, enterprise_blind_id: ent } });
    assert.equal(made.status, 200, made.text);
    const got = await callWorker('POST', '/api/codes/claim', { identity: who, body: { code: made.json.rawCode || made.json.code } });
    assert.equal(got.status, 200, got.text);
    return who;
  };
  const isoEnvelope = (from: any, to: any, ticketId: string) =>
    wdCrypto.sealSignedRelayMessage({
      ticketId,
      senderBlindId: from.blindId,
      senderPrivateKeyHex: from.privHex,
      senderPublicKeyHex: from.pubHex,
      recipientBlindId: to.blindId,
      recipientPublicKeyHex: to.pubHex,
      body: 'iso',
    });
  const isoSend = (from: any, to: any, ticketId: string, extra: any = {}) =>
    callWorker('POST', '/api/relay/send', {
      identity: from,
      body: { ticket_id: ticketId, recipient_blind_id: to.blindId, encrypted_payload: isoEnvelope(from, to, ticketId), ...extra },
    });
  const isoRow = (ticketId: string) =>
    d1.raw.prepare('SELECT * FROM transient_messages WHERE ticket_id = ? ORDER BY rowid DESC LIMIT 1').get(ticketId) as any;
  const isoAdminRow = (who: any) =>
    d1.raw.prepare('SELECT * FROM whitedesk_admins WHERE white_id = ?').get(who.blindId) as any;

  const isoGaB = await isoMember('global_admin', entIsoB);
  const isoAdmB = await isoMember('admin', entIsoB);
  const isoUserB = await isoMember('user', entIsoB);
  const isoAdmA = await isoMember('admin', entIsoA);
  const isoUserA = await isoMember('user', entIsoA);

  await test('S19 (I2): relay/send stays inside the enterprise; enterprise and 72 h limit are set by the server', async () => {
    assert.equal((await isoSend(isoUserA, isoAdmB, 'ISO-X1')).status, 403, 'user A -> admin B');
    assert.equal((await isoSend(isoAdmA, isoUserB, 'ISO-X2')).status, 403, 'admin A -> user B');
    for (const recipient of [entIsoB, `ent_${entIsoB}_global_admins_pool`, 'unassigned']) {
      const r = await isoSend(isoUserA, isoAdmB, 'ISO-X3', { recipient_blind_id: recipient, enterprise_blind_id: entIsoB, is_unassigned: true });
      assert.equal(r.status, 403, `pool of B via ${recipient}`);
    }
    assert.equal((await isoSend(stranger, isoAdmA, 'ISO-X4')).status, 403, 'caller without enterprise');
    assert.equal(isoRow('ISO-X1') || isoRow('ISO-X2') || isoRow('ISO-X3') || isoRow('ISO-X4'), undefined, 'nothing stored');

    const spoof = await isoSend(isoUserA, isoAdmA, 'ISO-OK', { enterprise_blind_id: entIsoB, expires_at: Date.now() + 365 * 86400_000 });
    assert.equal(spoof.status, 200, spoof.text);
    assert.equal(isoRow('ISO-OK').enterprise_blind_id, entIsoA, 'server decides the enterprise');
    assert.ok(isoRow('ISO-OK').expires_at <= Date.now() + 72 * 3600_000, 'max 72 h');
    assert.equal((await isoSend(isoAdmA, isoUserA, 'ISO-OK2')).status, 200, 'admin replies to own user');
    const pool = await isoSend(isoUserA, isoAdmA, 'ISO-POOL', {
      recipient_blind_id: 'unassigned', enterprise_blind_id: entIsoA, is_unassigned: true,
      encrypted_payload: wdCrypto.sealSignedRelayMessageMulti({
        ticketId: 'ISO-POOL', senderBlindId: isoUserA.blindId, senderPrivateKeyHex: isoUserA.privHex, senderPublicKeyHex: isoUserA.pubHex,
        recipients: [{ blindId: isoAdmA.blindId, publicKeyHex: isoAdmA.pubHex }], body: '{}',
      }),
    });
    assert.equal(pool.status, 200, pool.text);
  });

  await test('S20 (I2): support line works only between Global Admins and TheWhite', async () => {
    assert.equal((await isoSend(isoGaB, founder, 'ISO-SUP1')).status, 200, 'GA -> TheWhite');
    assert.equal((await isoSend(founder, isoGaB, 'ISO-SUP2')).status, 200, 'TheWhite -> GA');
    assert.equal((await isoSend(isoUserB, founder, 'ISO-SUP3')).status, 403, 'user -> TheWhite');
    assert.equal((await isoSend(founder, isoUserB, 'ISO-SUP4')).status, 403, 'TheWhite -> customer user');
  });

  await test('S21 (I3): reissue-twin cannot reach another enterprise or change its counters', async () => {
    const twin = (to: any) => ({ ticket_id: 'ISO-TW', recipient_blind_id: to.blindId, encrypted_payload: isoEnvelope(isoUserA, to, 'ISO-TW') });
    const reissue = (a: any, b: any, oldId: string, newId: string) =>
      callWorker('POST', '/api/tickets/reissue-twin', {
        identity: isoUserA,
        body: { twin_a: twin(a), twin_b: twin(b), old_admin_blind_id: oldId, new_admin_blind_id: newId, enterprise_blind_id: entIsoB },
      });
    const before = isoAdminRow(isoAdmB).counter;
    assert.equal((await reissue(isoAdmB, isoAdmA, isoAdmA.blindId, isoAdmB.blindId)).status, 409, 'a ticket without a time limit is never moved');
    d1.raw
      .prepare(
        `INSERT INTO whitedesk_ticket_sla (ticket_id, enterprise_blind_id, owner_blind_id, admin_blind_id, limit_minutes, due_at, updated_at)
         VALUES ('ISO-TW', ?, ?, ?, 30, 1, 1)`
      )
      .run(entIsoA, isoUserA.blindId, isoAdmA.blindId);
    assert.equal((await reissue(isoAdmB, isoAdmA, isoAdmA.blindId, isoAdmB.blindId)).status, 403, 'late, but the new admin is in another enterprise');
    assert.equal((await reissue(isoAdmA, isoAdmB, isoAdmB.blindId, isoAdmB.blindId)).status, 409, 'not the admin of this ticket');
    assert.equal(isoAdminRow(isoAdmB).counter, before, 'counter of B untouched');
    assert.equal((d1.raw.prepare(`SELECT COUNT(*) n FROM transient_messages WHERE ticket_id = 'ISO-TW'`).get() as any).n, 0);
  });

  await test('S22 (I4): Founder inbox does not show customer pools', async () => {
    const inbox = async (who: any) =>
      ((await callWorker('GET', '/api/relay/inbox', { identity: who })).json?.messages || []).map((m: any) => m.ticket_id);
    assert.ok(!(await inbox(founder)).includes('ISO-POOL'));
    assert.ok((await inbox(founder)).includes('ISO-SUP1'), 'Founder still gets support tickets');
    assert.ok((await inbox(isoAdmA)).includes('ISO-POOL'));
    assert.ok(!(await inbox(isoAdmB)).includes('ISO-POOL'));
    const row = isoRow('ISO-POOL');
    assert.equal((await callWorker('GET', `/api/relay/inbox?ticket_id=ISO-POOL`, { identity: founder })).json.messages.length, 0);
    assert.ok(row);
  });

  await test('S23 (I5): Founder has no authority inside customer enterprises, but still issues codes and licenses', async () => {
    const get = (p: string) => callWorker('GET', p, { identity: founder });
    for (const p of ['admins', 'orgs', 'apps', 'categories', 'users', 'bridges']) {
      assert.equal((await get(`/api/station/${p}?enterprise_blind_id=${entIsoB}`)).status, 403, p);
    }
    const all = await get('/api/station/admins?enterprise_blind_id=all');
    assert.equal(all.status, 200);
    assert.ok(!all.json.admins.some((a: any) => a.enterprise_blind_id === entIsoB), 'no customer admins in "all"');
    const remove = await callWorker('POST', '/api/station/admins', {
      identity: founder,
      body: { action: 'remove', target_blind_id: isoAdmB.blindId, enterprise_blind_id: entIsoB },
    });
    assert.equal(remove.status, 403);
    assert.ok(isoAdminRow(isoAdmB));
    const cfg = await get(`/api/enterprises/config?enterprise_blind_id=${entIsoB}`);
    assert.equal(cfg.status, 200);
    assert.ok(cfg.json.enterprise.resolved_plan_id && !('advanced_features_config' in cfg.json.enterprise));
    assert.equal(cfg.json.stats.admin_count, 2, 'license screen still gets its totals');
    assert.equal((await get('/api/enterprises/list')).status, 200);
    for (const type of ['global_admin', 'admin', 'user']) {
      const r = await callWorker('POST', '/api/codes/create', { identity: founder, body: { type, enterprise_blind_id: entIsoB } });
      assert.equal(r.status, 200, `${type}: ${r.text}`);
    }
  });

  await test('S24 (I6): push notifications stay inside the enterprise', async () => {
    const push = (from: any, body: any, p = '/api/push') => callWorker('POST', p, { identity: from, body });
    assert.equal((await push(isoUserA, { targetWhiteId: isoAdmB.blindId, title: 'x' }, '/api/push-notify')).status, 403);
    assert.equal((await push(isoUserA, { targetWhiteId: entIsoB, title: 'x' }, '/api/push-notify')).status, 403);
    assert.equal((await push(stranger, { targetWhiteId: 'unassigned', title: 'x' }, '/api/push-notify')).status, 403);
    assert.equal((await push(isoUserA, { action: 'send_call', targetWhiteId: isoAdmB.blindId, tenantId: entIsoB })).status, 403);
    assert.equal((await push(isoUserA, { action: 'send_call', targetWhiteId: 'unassigned', tenantId: entIsoB })).status, 403);
    assert.equal((await push(isoUserA, { action: 'cancel_call', targetWhiteId: isoAdmB.blindId })).status, 403);
    for (const action of ['broadcast_org', 'cancel_broadcast_org']) {
      assert.equal((await push(isoAdmA, { action, tenantId: entIsoB, orgId: 'all' })).status, 403, action);
      assert.equal((await push(stranger, { action, tenantId: '', orgId: 'all' })).status, 403, `${action} without enterprise`);
      assert.notEqual((await push(isoAdmA, { action, tenantId: entIsoA, orgId: 'all', targetMembers: [isoUserB.blindId] })).status, 403);
    }
    assert.notEqual((await push(isoUserA, { targetWhiteId: isoAdmA.blindId, title: 'x' }, '/api/push-notify')).status, 403);
    assert.notEqual((await push(isoUserA, { action: 'send_call', targetWhiteId: isoAdmA.blindId })).status, 403);
  });

  await test('S25 (I7): an enterprise named "TheWhite ..." does not receive support tickets', async () => {
    const alloc = () =>
      callWorker('POST', '/api/tickets/allocate', { identity: isoGaB, body: { root_support: true, category: 'root_support' } });
    assert.equal((await alloc()).json.assigned_admin_blind_id, founder.blindId);
    const root = (d1.raw.prepare('SELECT enterprise_blind_id e FROM whitedesk_enterprises WHERE is_founder_enterprise = 1').get() as any).e;
    d1.raw.prepare('UPDATE whitedesk_enterprises SET is_founder_enterprise = 0 WHERE enterprise_blind_id = ?').run(root);
    try {
      assert.equal((await alloc()).json.assigned_admin_blind_id, 'unassigned', 'the name alone is not enough');
    } finally {
      d1.raw.prepare('UPDATE whitedesk_enterprises SET is_founder_enterprise = 1 WHERE enterprise_blind_id = ?').run(root);
    }
  });

  await test('S26 (I8): a Global Admin cannot change, remove or take over an admin of another enterprise', async () => {
    const snapshot = JSON.stringify(isoAdminRow(isoAdmA));
    for (const action of ['toggle_active', 'remove', 'update_alloc', 'promote']) {
      const r = await callWorker('POST', '/api/station/admins', {
        identity: isoGaB,
        body: { action, target_blind_id: isoAdmA.blindId, enterprise_blind_id: entIsoB, role: 'admin' },
      });
      assert.equal(r.status, 403, action);
    }
    assert.equal(JSON.stringify(isoAdminRow(isoAdmA)), snapshot);
  });

  await test('S27: the profile shows the own unit, and an empty name removes the name', async () => {
    const me = () => callWorker('GET', '/api/auth/me', { identity: isoAdmA });
    const unit = isoAdminRow(isoAdmA).unit_id;
    const add = d1.raw.prepare('INSERT OR REPLACE INTO whitedesk_units (unit_id, enterprise_blind_id, name) VALUES (?, ?, ?)');
    add.run(unit, entIsoB, 'Other enterprise');
    assert.equal((await me()).json.unit_name, null, 'the same unit id of another enterprise is not shown');
    add.run(unit, entIsoA, 'Muhasebe');
    assert.equal((await me()).json.unit_name, 'Muhasebe');
    const rename = (alias: any) => callWorker('POST', '/api/auth/alias', { identity: isoAdmA, body: { alias } });
    assert.equal((await rename('Operatör 7')).status, 200);
    assert.equal((await me()).json.alias, 'Operatör 7');
    assert.equal((await rename('')).status, 200);
    assert.ok(!(await me()).json.alias);
    assert.equal((await rename(undefined)).status, 400);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSecurity Suite Result: ${results.length - failed.length}/${results.length} passed.\n`);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  if (failed.length > 0) process.exit(1);
}

runSuite().catch((err) => {
  console.error('Security suite crashed:', err);
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});
