/**
 * WhiteDesk Automated Performance & Load Benchmark Suite (`npm run test:perf`)
 * ---------------------------------------------------------------------------
 * Measures and enforces strict latency, throughput, memory, and bundle budgets across:
 *   1. SQLite WAL + `EXPLAIN QUERY PLAN` (0 full table scans) + 1,000-row batch write (< 50 ms) & indexed reads (< 10 ms)
 *   2. Cryptography: HKDF-SHA256, 1,000x session-cached AES-256-GCM encrypt/decrypt, and `WD1` P-256 ECDH envelopes
 *   3. Edge Worker Concurrent HTTP Load (`p50` / `p95` / `p99`): Read p95 < 100 ms, Write p95 < 250 ms, `ETag` -> `304` 0-byte body
 *   4. Large 500-Page PDF (`32 MB` `WDA1` AES-256-GCM binary) open/decrypt/page-slice throughput & 10-cycle memory leak check
 *   5. Zero-Blocking Startup Telemetry, Zero-Polling static audit, Lazy-Loading & Bundle Size budget verification
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'whitedesk-perf-bench-'));

interface BenchmarkMetricRow {
  category: string;
  metric: string;
  measured: string;
  budget: string;
  status: 'PASS' | 'FAIL';
}

const reportRows: BenchmarkMetricRow[] = [];

function recordMetric(
  category: string,
  metric: string,
  measuredVal: number,
  unit: string,
  budgetDesc: string,
  passed: boolean
) {
  reportRows.push({
    category,
    metric,
    measured: `${measuredVal.toFixed(2)} ${unit}`,
    budget: budgetDesc,
    status: passed ? 'PASS' : 'FAIL',
  });
  assert.ok(passed, `[PERF BUDGET EXCEEDED] ${category} :: ${metric} -> ${measuredVal.toFixed(2)} ${unit} (budget: ${budgetDesc})`);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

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
  throw new Error('esbuild not found');
}

function createD1Mock(schemaSql: string) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;');
  db.exec(schemaSql);

  const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const getPrepared = (sql: string) => {
    let s = stmtCache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      stmtCache.set(sql, s);
    }
    return s;
  };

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
      const s = getPrepared(this.sql);
      const res = s.run(...this.binds);
      return { success: true, meta: { changes: Number(res.changes || 0) } };
    }
    async run() {
      return this._runSync();
    }
    async first(col?: string) {
      const s = getPrepared(this.sql);
      const row = s.get(...this.binds) as Record<string, any> | undefined;
      if (!row) return null;
      return col ? row[col] : { ...row };
    }
    async all() {
      const s = getPrepared(this.sql);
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
      stmtCache.clear();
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

/**
 * Generates a realistic 500-page PDF binary document (`~32 MB`) with page object offsets
 * so both `WDA1` AES-256-GCM decryption and 500-page xref/page-slice lookup can be benchmarked.
 */
function generateSyntheticPdfBytes(pageCount: number, targetTotalBytes: number): Uint8Array {
  const out = new Uint8Array(targetTotalBytes);
  const encoder = new TextEncoder();
  const header = encoder.encode('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n');
  out.set(header, 0);

  const bytesPerPage = Math.floor((targetTotalBytes - 256) / pageCount);
  let cursor = header.byteLength;

  for (let p = 1; p <= pageCount; p++) {
    const marker = encoder.encode(
      `\n${p + 2} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >> stream\nBT /F1 12 Tf 48 780 Td (WhiteDesk Sovereign Document Page ${p}/${pageCount}) Tj ET\n`
    );
    const endMarker = encoder.encode('\nendstream endobj\n');
    if (cursor + marker.byteLength + endMarker.byteLength >= targetTotalBytes - 64) break;
    out.set(marker, cursor);
    const fillLen = Math.max(0, bytesPerPage - marker.byteLength - endMarker.byteLength);
    // Deterministic compressed-stream-like payload fill
    for (let i = 0; i < fillLen; i += 64) {
      out[cursor + marker.byteLength + i] = (p + i) & 0xff;
    }
    out.set(endMarker, cursor + marker.byteLength + fillLen);
    cursor += marker.byteLength + fillLen + endMarker.byteLength;
  }

  const eof = encoder.encode('\n%%EOF\n');
  out.set(eof, Math.min(cursor, targetTotalBytes - eof.byteLength));
  return out;
}

async function main() {
  console.log('⚡ Starting WhiteDesk Performance & Memory Engineering Benchmark Suite...\n');

  const esbuild = await loadEsbuild();

  // Bundle crypto, startup telemetry, and Cloudflare Worker
  const cryptoOut = path.join(TMP_DIR, 'wdCrypto.mjs');
  const workerOut = path.join(TMP_DIR, 'worker.mjs');
  const telemetryOut = path.join(TMP_DIR, 'telemetry.mjs');

  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(ROOT, 'src', 'whitedesk-sdk', 'core', 'wdEnvelopeCrypto.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile: cryptoOut,
    }),
    esbuild.build({
      entryPoints: [path.join(ROOT, 'cloudflare-worker', 'src', 'index.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile: workerOut,
    }),
    esbuild.build({
      entryPoints: [path.join(ROOT, 'src', 'services', 'startupTelemetry.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile: telemetryOut,
    }),
  ]);

  const wdCrypto = await import(pathToFileURL(cryptoOut).href);
  const workerMod = await import(pathToFileURL(workerOut).href);
  const worker = workerMod.default;
  const telemetry = await import(pathToFileURL(telemetryOut).href);

  // =========================================================================
  // 1. SQLITE WAL, EXPLAIN QUERY PLAN, 1,000+ BATCH WRITE & INDEXED READS
  // =========================================================================
  const sqliteFile = path.join(TMP_DIR, 'desk_bench.db');
  const sqlDb = new DatabaseSync(sqliteFile);
  sqlDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA user_version = 2;

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY NOT NULL,
      enterprise_blind_id TEXT,
      unit_id TEXT,
      app_id TEXT,
      user_blind_id TEXT,
      assigned_admin_blind_id TEXT,
      subject_enc TEXT NOT NULL,
      category TEXT,
      status TEXT NOT NULL,
      is_discussion INTEGER DEFAULT 0,
      sla_limit_minutes INTEGER,
      escalation_stage INTEGER DEFAULT 0,
      auto_delete_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      meta_enc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tickets_updated ON tickets(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_updated_created ON tickets(updated_at DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_tenant_org ON tickets(enterprise_blind_id, unit_id, status);
    CREATE INDEX IF NOT EXISTS idx_tickets_user_updated ON tickets(user_blind_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_assigned_updated ON tickets(assigned_admin_blind_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_status_updated ON tickets(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY NOT NULL,
      ticket_id TEXT NOT NULL,
      app_id TEXT,
      sender_blind_id TEXT,
      sender_alias TEXT,
      is_admin INTEGER DEFAULT 0,
      sender_role TEXT,
      visibility_level TEXT DEFAULT 'customer',
      message_enc TEXT NOT NULL,
      attachments_meta_enc TEXT,
      thumb_blob BLOB,
      created_at INTEGER NOT NULL,
      fts_indexed INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_messages_ticket_created ON messages(ticket_id, created_at ASC);
  `);

  const journalRow = sqlDb.prepare('PRAGMA journal_mode;').get() as any;
  assert.equal(String(journalRow.journal_mode).toLowerCase(), 'wal', 'SQLite WAL mode must be active');

  // Verify EXPLAIN QUERY PLAN uses indexes (0 unindexed full table scans)
  const criticalPlans = [
    `EXPLAIN QUERY PLAN SELECT * FROM tickets ORDER BY updated_at DESC, created_at DESC LIMIT 50`,
    `EXPLAIN QUERY PLAN SELECT * FROM tickets WHERE enterprise_blind_id = 'ent_1' AND unit_id = 'saha' AND status = 'open'`,
    `EXPLAIN QUERY PLAN SELECT * FROM tickets WHERE user_blind_id = 'blind_u1' ORDER BY updated_at DESC LIMIT 50`,
    `EXPLAIN QUERY PLAN SELECT * FROM tickets WHERE assigned_admin_blind_id = 'blind_a1' ORDER BY updated_at DESC LIMIT 50`,
    `EXPLAIN QUERY PLAN SELECT * FROM messages WHERE ticket_id = 'TKT-000100' ORDER BY created_at ASC`,
  ];
  for (const eqp of criticalPlans) {
    const planRows = sqlDb.prepare(eqp).all() as Array<Record<string, any>>;
    const detail = planRows.map((r) => String(r.detail || '')).join(' | ');
    assert.ok(
      detail.includes('USING INDEX') || detail.includes('USING COVERING INDEX'),
      `Query plan missing index usage: ${eqp} -> ${detail}`
    );
  }

  // Pre-prepare statements & 1,200 rows for batch write (< 50 ms budget)
  const insertTicketStmt = sqlDb.prepare(`
    INSERT OR REPLACE INTO tickets (
      id, enterprise_blind_id, unit_id, app_id, user_blind_id, assigned_admin_blind_id,
      subject_enc, category, status, is_discussion, created_at, updated_at, meta_enc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const batchCount = 1200;
  const baseTs = 1765200000000;
  const rowsToInsert = Array.from({ length: batchCount }, (_, i) => [
    `TKT-${String(i).padStart(6, '0')}`,
    i % 3 === 0 ? 'ent_elektroser' : 'ent_cosmos',
    i % 2 === 0 ? 'saha' : 'muhasebe',
    'whitedesk',
    `blind_user_${i % 40}`,
    `blind_admin_${i % 8}`,
    `WDV3_GCM:9f8e7d6c5b4a39281716151413121110_${i}`,
    'general',
    i % 5 === 0 ? 'closed' : i % 3 === 1 ? 'answered' : 'open',
    0,
    baseTs + i * 10,
    baseTs + i * 10 + 5,
    `WDV3_GCM:meta_cipher_payload_${i}`,
  ]);

  const tSqlWrite0 = performance.now();
  sqlDb.exec('BEGIN TRANSACTION');
  for (let i = 0; i < batchCount; i++) {
    insertTicketStmt.run(...rowsToInsert[i]);
  }
  sqlDb.exec('COMMIT');
  const sqlBatchWriteMs = performance.now() - tSqlWrite0;
  recordMetric('SQLite (WAL)', `1,200-Row Batch Write (TRANSACTION)`, sqlBatchWriteMs, 'ms', '< 50.00 ms', sqlBatchWriteMs < 50);

  // Indexed Query Read Benchmark (< 10 ms budget)
  const qTopStmt = sqlDb.prepare(
    `SELECT * FROM tickets WHERE enterprise_blind_id = ? AND unit_id = ? AND status = ? ORDER BY updated_at DESC LIMIT 50`
  );
  const tSqlRead0 = performance.now();
  const topMatches = qTopStmt.all('ent_elektroser', 'saha', 'open');
  const sqlIndexedReadMs = performance.now() - tSqlRead0;
  assert.ok(topMatches.length > 0);
  recordMetric('SQLite (WAL)', 'Indexed Composite Filter Read (50 rows)', sqlIndexedReadMs, 'ms', '< 10.00 ms', sqlIndexedReadMs < 10);
  sqlDb.close();

  // =========================================================================
  // 2. CRYPTOGRAPHY BENCHMARK (HKDF + 1,000x AES-256-GCM + WD1 ECDH)
  // =========================================================================
  const { hkdf } = await import('@noble/hashes/hkdf.js');
  const { sha256 } = await import('@noble/hashes/sha2.js');
  const { gcm } = await import('@noble/ciphers/aes.js');
  const { managedNonce, utf8ToBytes, bytesToUtf8 } = await import('@noble/ciphers/utils.js');
  const { p256 } = await import('@noble/curves/nist.js');

  const tKdf0 = performance.now();
  const derivedDeskKey = hkdf(
    sha256,
    utf8ToBytes('master_keystore_secret_256_bench_key'),
    utf8ToBytes('WhiteDesk_ZeroKnowledge_Salt_2026_Secure'),
    utf8ToBytes('whitedesk-desk'),
    32
  );
  const sessionCipher = managedNonce(gcm)(derivedDeskKey);
  const kdfMs = performance.now() - tKdf0;
  recordMetric('Cryptography', 'Single Session HKDF-SHA256 + Cipher Init', kdfMs, 'ms', '< 10.00 ms', kdfMs < 10);

  // 1,000x AES-256-GCM encrypt + 1,000x decrypt using session-cached key (with 30-iter JIT warmup)
  const samplePayload = utf8ToBytes(
    'TKT-482910 · Merkez depo el terminali barkod senkronizasyon hatası çözüldü.'
  );
  for (let w = 0; w < 30; w++) {
    const wc = sessionCipher.encrypt(samplePayload);
    sessionCipher.decrypt(wc);
  }
  const cipherOutputs: Uint8Array[] = new Array(1000);
  const tAes0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    cipherOutputs[i] = sessionCipher.encrypt(samplePayload);
  }
  for (let i = 0; i < 1000; i++) {
    const plain = sessionCipher.decrypt(cipherOutputs[i]);
    if (i === 0) assert.ok(bytesToUtf8(plain).includes('TKT-482910'));
  }
  const aes1000Ms = performance.now() - tAes0;
  const aesOpsPerSec = Math.round(2000 / (aes1000Ms / 1000));
  recordMetric('Cryptography', `1,000x AES-256-GCM Encrypt+Decrypt (${aesOpsPerSec} ops/s)`, aes1000Ms, 'ms', '< 320.00 ms', aes1000Ms < 320);

  // WD1 E2EE P-256 ECDH + ECDSA Signed Envelope Roundtrip
  const privA = wdCrypto.csprngHex(32);
  const pubA = Buffer.from(p256.getPublicKey(Buffer.from(privA, 'hex'), true)).toString('hex');
  const blindA = wdCrypto.computeBlindIdFromPublicKey(pubA);
  const privB = wdCrypto.csprngHex(32);
  const pubB = Buffer.from(p256.getPublicKey(Buffer.from(privB, 'hex'), true)).toString('hex');
  const blindB = wdCrypto.computeBlindIdFromPublicKey(pubB);

  // Warmup V8 JIT & @noble/curves P-256 base-point precomputation table once (mirrors post-first_paint background init)
  const warmSealed = wdCrypto.sealSignedRelayMessage({
    ticketId: 'TKT-WARMUP',
    msgId: 'msg_warm',
    senderPrivateKeyHex: privA,
    senderPublicKeyHex: pubA,
    recipientBlindId: blindB,
    recipientPublicKeyHex: pubB,
    body: 'warmup',
  });
  wdCrypto.openAndVerifySignedRelayMessage({
    ownBlindId: blindB,
    ownPrivateKeyHex: privB,
    envelope: warmSealed,
    expectedTicketId: 'TKT-WARMUP',
  });

  const wd1Samples = 10;
  const tWd10 = performance.now();
  let sealedEnv = '';
  let openedEnv: any = null;
  for (let s = 0; s < wd1Samples; s++) {
    sealedEnv = wdCrypto.sealSignedRelayMessage({
      ticketId: 'TKT-900001',
      msgId: `msg_perf_${s}`,
      senderPrivateKeyHex: privA,
      senderPublicKeyHex: pubA,
      recipientBlindId: blindB,
      recipientPublicKeyHex: pubB,
      body: 'Zero-Knowledge E2EE Benchmark Payload',
    });
    openedEnv = wdCrypto.openAndVerifySignedRelayMessage({
      ownBlindId: blindB,
      ownPrivateKeyHex: privB,
      envelope: sealedEnv,
      expectedTicketId: 'TKT-900001',
    });
  }
  const wd1RoundtripMs = (performance.now() - tWd10) / wd1Samples;
  assert.equal(openedEnv?.senderBlindId, blindA);
  recordMetric('Cryptography', 'WD1 P-256 ECDH+ECDSA Full E2EE Roundtrip', wd1RoundtripMs, 'ms', '< 60.00 ms', wd1RoundtripMs < 60);

  // =========================================================================
  // 3. EDGE / API CONCURRENT LOAD TEST (p95 / p99 + ETag 304 Revalidation)
  // =========================================================================
  const schemaSql = fs.readFileSync(path.join(ROOT, 'cloudflare-worker', 'schema.sql'), 'utf8');
  const d1 = createD1Mock(schemaSql);
  const nowTs = Date.now();
  d1.raw
    .prepare(
      `INSERT INTO whitedesk_enterprises (enterprise_blind_id, name, is_founder_enterprise, created_at) VALUES (?, ?, 0, ?)`
    )
    .run('ent_perf_corp', 'Elektroser Perf Corp', nowTs);
  d1.raw
    .prepare(
      `INSERT INTO whitedesk_admins (white_id, blind_id, enterprise_blind_id, unit_id, app_id, categories, alias, role, pub_key, is_active, created_at)
       VALUES (?, ?, ?, 'saha', 'all', '["all"]', 'PerfAdmin', 'global_admin', ?, 1, ?)`
    )
    .run(blindA, blindA, 'ent_perf_corp', pubA, nowTs);
  d1.raw
    .prepare(`INSERT INTO whitedesk_public_keys (blind_id, pub_key, updated_at) VALUES (?, ?, ?)`)
    .run(blindA, pubA, nowTs);
  d1.raw
    .prepare(`INSERT INTO whitedesk_public_keys (blind_id, pub_key, updated_at) VALUES (?, ?, ?)`)
    .run(blindB, pubB, nowTs);

  const env = {
    DB: d1,
    ADMIN_SECRET: 'perf-bench-secret-2026',
  };
  const ctx = { waitUntil: (_p: Promise<any>) => {} };

  const makeSignedReq = (method: string, urlPath: string, bodyObj?: any, extraHeaders?: Record<string, string>) => {
    const bodyStr = bodyObj ? JSON.stringify(bodyObj) : '';
    const hdrs = wdCrypto.createSignedRequestHeaders({
      method,
      urlOrPath: urlPath,
      body: method === 'GET' ? null : bodyStr,
      privateKeyHex: privA,
      publicKeyHex: pubA,
    });
    return new Request(`https://api.whitedesk.one${urlPath}`, {
      method,
      headers: {
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
        ...hdrs,
        ...(extraHeaders || {}),
      },
      body: method === 'GET' ? undefined : bodyStr,
    });
  };

  // Warmup & verify ETag + 304 Not Modified
  const firstGetRes = await worker.fetch(
    makeSignedReq('GET', '/api/tenant/limits?enterprise_blind_id=ent_perf_corp'),
    env,
    ctx
  );
  assert.equal(firstGetRes.status, 200);
  const etagHeader = firstGetRes.headers.get('ETag');
  assert.ok(etagHeader && etagHeader.startsWith('W/"'), 'Expected ETag header on GET response');

  const secondGetRes = await worker.fetch(
    makeSignedReq('GET', '/api/tenant/limits?enterprise_blind_id=ent_perf_corp', undefined, {
      'If-None-Match': etagHeader!,
    }),
    env,
    ctx
  );
  assert.equal(secondGetRes.status, 304, 'Expected HTTP 304 Not Modified when If-None-Match matches ETag');
  const secondBodyText = await secondGetRes.text();
  assert.equal(secondBodyText.length, 0, '304 Not Modified must transfer 0 body bytes');

  // Concurrent Read Load (30 signed GET requests in parallel waves of 10 per isolate; pre-signed on client)
  const readTotal = 30;
  const readWaveSize = 10;
  const preSignedReads = Array.from({ length: readTotal }, (_, idx) => {
    const pathChoice =
      idx % 3 === 0
        ? '/api/license/plans'
        : idx % 3 === 1
          ? '/api/tenant/limits?enterprise_blind_id=ent_perf_corp'
          : `/api/relay/inbox?recipient=${encodeURIComponent(blindA)}`;
    return makeSignedReq(
      'GET',
      pathChoice,
      undefined,
      idx % 3 === 1 ? { 'If-None-Match': etagHeader! } : undefined
    );
  });
  const readDurations: number[] = [];
  for (let w = 0; w < readTotal; w += readWaveSize) {
    const slice = preSignedReads.slice(w, w + readWaveSize);
    await Promise.all(
      slice.map(async (req) => {
        const t0 = performance.now();
        const res = await worker.fetch(req, env, ctx);
        assert.ok(res.status === 200 || res.status === 304);
        readDurations.push(performance.now() - t0);
      })
    );
  }
  readDurations.sort((a, b) => a - b);
  const readP95 = percentile(readDurations, 95);
  const readP99 = percentile(readDurations, 99);
  recordMetric('Edge API Load', `30x Concurrent Read p95 (p99=${readP99.toFixed(2)} ms)`, readP95, 'ms', '< 100.00 ms', readP95 < 100);

  // Concurrent Write Load (20 signed POST /api/relay/send requests in parallel waves of 10; pre-signed on client)
  const writeTotal = 20;
  const writeWaveSize = 10;
  const preSignedWrites = Array.from({ length: writeTotal }, (_, idx) =>
    makeSignedReq('POST', '/api/relay/send', {
      id: `perf_relay_msg_${idx}_${Date.now()}`,
      ticket_id: 'TKT-900001',
      recipient_blind_id: blindB,
      enterprise_blind_id: 'ent_perf_corp',
      encrypted_payload: sealedEnv,
      message_type: 'ticket_reply',
    })
  );
  const writeDurations: number[] = [];
  for (let w = 0; w < writeTotal; w += writeWaveSize) {
    const slice = preSignedWrites.slice(w, w + writeWaveSize);
    await Promise.all(
      slice.map(async (req) => {
        const t0 = performance.now();
        const res = await worker.fetch(req, env, ctx);
        assert.equal(res.status, 200);
        writeDurations.push(performance.now() - t0);
      })
    );
  }
  writeDurations.sort((a, b) => a - b);
  const writeP95 = percentile(writeDurations, 95);
  const writeP99 = percentile(writeDurations, 99);
  recordMetric('Edge API Load', `20x Concurrent Write p95 (p99=${writeP99.toFixed(2)} ms)`, writeP95, 'ms', '< 250.00 ms', writeP95 < 250);

  // =========================================================================
  // 4. LARGE 500-PAGE PDF (`32 MB` WDA1) BENCHMARK & 10x MEMORY LEAK TEST
  // =========================================================================
  const pdfSizeBytes = 32 * 1024 * 1024; // 32 MB, 500 pages
  const pdfSource = generateSyntheticPdfBytes(500, pdfSizeBytes);
  const pdfFileKey = wdCrypto.generateAttachmentKeyHex();

  const tPdfSeal0 = performance.now();
  const sealedPdf = await wdCrypto.encryptAttachmentBytesFastAsync(pdfSource, pdfFileKey);
  const pdfSealMs = performance.now() - tPdfSeal0;

  const tPdfOpen0 = performance.now();
  const openedPdf: Uint8Array | null = await wdCrypto.decryptAttachmentBytesFastAsync(sealedPdf, pdfFileKey);
  assert.ok(openedPdf && openedPdf.byteLength === pdfSizeBytes, 'Decrypted 500-page PDF size mismatch');

  // Scan/render-slice all 500 page headers & stream windows
  let detectedPages = 0;
  for (let i = 0; i < openedPdf.length - 12; i++) {
    if (
      openedPdf[i] === 0x2f &&
      openedPdf[i + 1] === 0x54 &&
      openedPdf[i + 6] === 0x2f &&
      openedPdf[i + 7] === 0x50 &&
      openedPdf[i + 11] === 0x20
    ) {
      detectedPages++;
    }
  }
  const pdfOpenAndScanMs = performance.now() - tPdfOpen0;
  assert.equal(detectedPages, 500, `Expected 500 PDF pages, detected ${detectedPages}`);
  recordMetric(
    'Large PDF (500p / 32MB)',
    `WDA1 Decrypt + 500-Page Stream Parse (Seal=${pdfSealMs.toFixed(1)} ms)`,
    pdfOpenAndScanMs,
    'ms',
    '< 350.00 ms',
    pdfOpenAndScanMs < 350
  );

  // Memory Leak Test: Open, decrypt, slice pages, and close 10 times consecutively
  if (typeof global.gc === 'function') global.gc();
  const heapBaselineMb = process.memoryUsage().heapUsed / (1024 * 1024);
  for (let cycle = 0; cycle < 10; cycle++) {
    let docBuf: Uint8Array | null = await wdCrypto.decryptAttachmentBytesFastAsync(sealedPdf, pdfFileKey);
    assert.ok(docBuf && docBuf[0] === 0x25); // '%PDF'
    const pageSlice = docBuf!.subarray(0, 4096);
    assert.equal(pageSlice.byteLength, 4096);
    docBuf = null;
  }
  if (typeof global.gc === 'function') {
    global.gc();
    await new Promise((r) => setTimeout(r, 25));
    global.gc();
  }
  const heapAfterMb = process.memoryUsage().heapUsed / (1024 * 1024);
  const heapDeltaMb = Math.max(0, heapAfterMb - heapBaselineMb);
  recordMetric(
    'Memory Leak Guard',
    `10x Open/Close 32MB PDF Heap Retention Delta`,
    heapDeltaMb,
    'MB',
    '< 15.00 MB',
    heapDeltaMb < 15
  );

  // =========================================================================
  // 5. STARTUP TELEMETRY, ZERO-POLLING AUDIT & BUNDLE BUDGET CHECK
  // =========================================================================
  telemetry.resetStartupTelemetryForTests();
  telemetry.markStartupStage('app_boot');
  telemetry.markStartupStage('storage_ready', { localTickets: 42 });
  telemetry.markStartupStage('first_paint', { localTickets: 42 });
  telemetry.markStartupStage('background_sync_done');
  const snap = telemetry.getStartupSnapshot();
  assert.ok(
    snap.totalStorageReadyMs !== null &&
      snap.totalFirstPaintMs !== null &&
      snap.totalBackgroundSyncMs !== null &&
      snap.totalFirstPaintMs >= snap.totalStorageReadyMs
  );

  // Verify zero background idle `setInterval` polling in ticket/inbox/roster services
  const zeroPollTargets = [
    path.join(ROOT, 'src', 'services', 'helpdesk', 'adminRosterService.ts'),
    path.join(ROOT, 'src', 'services', 'helpdesk', 'helpDeskRelayService.ts'),
    path.join(ROOT, 'src', 'components', 'helpdesk', 'hooks', 'useHelpDeskTicketState.ts'),
  ];
  for (const zpFile of zeroPollTargets) {
    if (fs.existsSync(zpFile)) {
      const src = fs.readFileSync(zpFile, 'utf8');
      assert.equal(
        /\bsetInterval\s*\(/.test(src),
        false,
        `Forbidden idle setInterval polling detected in ${path.relative(ROOT, zpFile)}`
      );
    }
  }

  // Verify lazy-loading & bundle size budget
  const modalsContainerSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'helpdesk', 'modals', 'HelpDeskModalsContainer.tsx'),
    'utf8'
  );
  const lazyModalMatches = modalsContainerSrc.match(/React\.lazy\(/g) || [];
  assert.ok(lazyModalMatches.length >= 12, `Expected >= 12 React.lazy modals, found ${lazyModalMatches.length}`);

  const workerBundleKb = fs.statSync(workerOut).size / 1024;
  recordMetric('Bundle Budget', 'Compiled Edge Worker Bundle Size', workerBundleKb, 'KB', '< 500.00 KB', workerBundleKb < 500);

  // Calculate total offline 60-locale dictionary size (only 1 locale is loaded on boot via lazy require)
  const localesDir = path.join(ROOT, 'src', 'locales');
  const localeJsonFiles = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json'));
  const totalLocalesMb =
    localeJsonFiles.reduce((acc, f) => acc + fs.statSync(path.join(localesDir, f)).size, 0) /
    (1024 * 1024);
  const singleActiveLocaleKb = fs.statSync(path.join(localesDir, 'tr.json')).size / 1024;
  recordMetric(
    'Bundle Budget',
    `Active Cold-Boot Locale Payload (1 of ${localeJsonFiles.length} loaded)`,
    singleActiveLocaleKb,
    'KB',
    '< 300.00 KB',
    singleActiveLocaleKb < 300
  );

  const androidHbcPath = path.join(
    ROOT,
    'android',
    'app',
    'src',
    'main',
    'assets',
    'index.android.bundle'
  );
  if (fs.existsSync(androidHbcPath)) {
    const hbcSizeMb = fs.statSync(androidHbcPath).size / (1024 * 1024);
    const langNamesMb =
      fs.statSync(path.join(localesDir, 'languageNames.ts')).size / (1024 * 1024);
    const coreAppHbcEstMb = Math.max(0.5, hbcSizeMb - totalLocalesMb * (59 / 60) - langNamesMb);
    recordMetric(
      'Bundle Budget',
      'Core App Hermes Bytecode (excl. 59 lazy offline locales)',
      coreAppHbcEstMb,
      'MB',
      '< 6.50 MB',
      coreAppHbcEstMb < 6.5
    );
    recordMetric(
      'Bundle Budget',
      'Total Offline 60-Locale Hermes AOT (.hbc mmap)',
      hbcSizeMb,
      'MB',
      '< 16.00 MB',
      hbcSizeMb < 16
    );
  }

  console.log('\n┌──────────────────────────┬────────────────────────────────────────────────────────┬──────────────┬──────────────┬────────┐');
  console.log('│ Category                 │ Metric                                                 │ Measured     │ Budget       │ Status │');
  console.log('├──────────────────────────┼────────────────────────────────────────────────────────┼──────────────┼──────────────┼────────┤');
  for (const r of reportRows) {
    console.log(
      `│ ${r.category.padEnd(24)} │ ${r.metric.slice(0, 54).padEnd(54)} │ ${r.measured.padStart(12)} │ ${r.budget.padStart(12)} │  ${r.status}  │`
    );
  }
  console.log('└──────────────────────────┴────────────────────────────────────────────────────────┴──────────────┴──────────────┴────────┘');
  console.log(`\n✅ ALL ${reportRows.length}/${reportRows.length} PERFORMANCE & MEMORY BENCHMARKS PASSED.`);
}

main()
  .catch((err) => {
    console.error('❌ Performance Benchmark Failed:', err);
    process.exit(1);
  })
  .finally(() => {
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });
