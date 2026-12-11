import { authenticateSignedRequest, computeBlindIdFromPublicKey, verifyUtf8WithP256, type AuthenticatedCaller } from './securityAuth';
import { sendFcmPushNotification } from './fcm';

/**
 * Federal Data Harvest: the phones of an enterprise hand their tickets to its Global Admin.
 *
 * The Global Admin signs an order, every target phone seals its tickets for that Global Admin and puts them in R2,
 * the Global Admin's phone downloads them and confirms, and the confirmed files are deleted from R2.
 * The server never sees plain text: it stores the signed order, encrypted parts and a sealed manifest.
 */

interface HarvestEnv {
  DB?: D1Database;
  BUCKET?: R2Bucket;
  FIREBASE_SERVICE_ACCOUNT?: string;
}

export interface HarvestDirective {
  v: 1;
  jobId: string;
  enterpriseId: string;
  initiator: string;
  roles: ('admin' | 'user')[];
  unitId: string | null;
  appId: string | null;
  /** Only these people; used for the last harvest of an admin whose authority is being removed */
  people: string[] | null;
  createdAt: number;
}

/** Equal to the longest time FCM keeps a signal for a phone that is switched off. */
const JOB_TTL_MS = 28 * 24 * 3600_000;
const PUSH_TTL = '2419200s';
const WAKE_BATCH = 40;
const MAX_PART_BYTES = 4 * 1024 * 1024 + 1024;
const MAX_PARTS = 4000;
const MAX_MANIFEST_CHARS = 16_384;
const CLOCK_SKEW_MS = 10 * 60_000;

const JOB_ID = /^fdh_[a-z0-9_]{12,64}$/;
const BLIND_ID = /^blind_[0-9a-f]{32}$/;

const partKey = (jobId: string, blindId: string, index: number) =>
  `harvest/${jobId}/${blindId}/${String(index).padStart(4, '0')}.enc`;

export async function createHarvestTables(db: D1Database): Promise<void> {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS whitedesk_harvest_jobs (
       job_id TEXT PRIMARY KEY,
       enterprise_blind_id TEXT NOT NULL,
       initiator_blind_id TEXT NOT NULL,
       initiator_pub_key TEXT NOT NULL,
       directive TEXT NOT NULL,
       signature TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       expires_at INTEGER NOT NULL
     )`,
    `CREATE TABLE IF NOT EXISTS whitedesk_harvest_targets (
       job_id TEXT NOT NULL,
       blind_id TEXT NOT NULL,
       role TEXT NOT NULL,
       alias TEXT,
       status TEXT NOT NULL DEFAULT 'waiting',
       signalled_at INTEGER NOT NULL DEFAULT 0,
       parts INTEGER NOT NULL DEFAULT 0,
       manifest TEXT,
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (job_id, blind_id)
     )`,
    'CREATE INDEX IF NOT EXISTS idx_whitedesk_harvest_target ON whitedesk_harvest_targets(blind_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_whitedesk_harvest_initiator ON whitedesk_harvest_jobs(initiator_blind_id)',
  ]) {
    await db.prepare(sql).run();
  }
}

/** For `GET /api/auth/me`: orders this phone must answer, and packages waiting for this Global Admin. */
export async function countHarvestWork(db: D1Database, blindId: string): Promise<{ tasks: number; ready: number }> {
  try {
    const now = Date.now();
    const [tasks, ready] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM whitedesk_harvest_targets t JOIN whitedesk_harvest_jobs j ON j.job_id = t.job_id
           WHERE t.blind_id = ? AND t.status = 'waiting' AND j.expires_at > ?`
        )
        .bind(blindId, now)
        .first<{ n: number }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM whitedesk_harvest_jobs j JOIN whitedesk_harvest_targets t ON t.job_id = j.job_id
           WHERE j.initiator_blind_id = ? AND t.status = 'delivered' AND j.expires_at > ?`
        )
        .bind(blindId, now)
        .first<{ n: number }>(),
    ]);
    return { tasks: Number(tasks?.n || 0), ready: Number(ready?.n || 0) };
  } catch {
    return { tasks: 0, ready: 0 };
  }
}

async function deleteFiles(env: HarvestEnv, prefix: string): Promise<void> {
  if (!env.BUCKET) return;
  for (;;) {
    const page = await env.BUCKET.list({ prefix, limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (keys.length === 0) return;
    await env.BUCKET.delete(keys);
    if (!page.truncated) return;
  }
}

/** Hourly: a harvest nobody finished in time leaves nothing behind. */
export async function purgeExpiredHarvests(env: HarvestEnv, now: number): Promise<void> {
  if (!env.DB) return;
  const { results } = await env.DB.prepare('SELECT job_id FROM whitedesk_harvest_jobs WHERE expires_at < ? LIMIT 20')
    .bind(now)
    .all<{ job_id: string }>();
  for (const { job_id } of results || []) {
    await deleteFiles(env, `harvest/${job_id}/`);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM whitedesk_harvest_targets WHERE job_id = ?').bind(job_id),
      env.DB.prepare('DELETE FROM whitedesk_harvest_jobs WHERE job_id = ?').bind(job_id),
    ]);
  }
}

/**
 * Silent signal. App versions without harvest only re-read their role, even older ones drop it as a message from
 * oneself. It carries nothing; the phone asks the server with its own signature.
 */
async function signalPhones(env: HarvestEnv, ids: string[]): Promise<void> {
  await Promise.allSettled(
    ids.map((id) =>
      sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, [`topic:${id}`], {
        priority: 'high',
        ttl: PUSH_TTL,
        data: { type: 'helpdesk_message', silent: 'authority_refresh', harvest: '1', callerWhiteId: id },
      })
    )
  );
}

function parseDirective(raw: unknown): HarvestDirective | null {
  try {
    const d = JSON.parse(String(raw || '')) as HarvestDirective;
    if (d?.v !== 1 || !JOB_ID.test(d.jobId) || !d.enterpriseId || !BLIND_ID.test(d.initiator)) return null;
    if (!Array.isArray(d.roles) || d.roles.length === 0 || d.roles.some((r) => r !== 'admin' && r !== 'user')) return null;
    if (d.people !== null && (!Array.isArray(d.people) || d.people.length === 0 || d.people.length > 40 || d.people.some((p) => !BLIND_ID.test(p)))) {
      return null;
    }
    return Number.isFinite(d.createdAt) ? d : null;
  } catch {
    return null;
  }
}

async function insertTargets(db: D1Database, d: HarvestDirective, now: number): Promise<void> {
  const only = d.people ? ` AND LOWER(%ID%) IN (${d.people.map(() => '?').join(',')})` : '';
  const people = d.people || [];
  if (d.roles.includes('admin')) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO whitedesk_harvest_targets (job_id, blind_id, role, alias, updated_at)
         SELECT ?, LOWER(COALESCE(blind_id, white_id)), 'admin', alias, ? FROM whitedesk_admins
         WHERE enterprise_blind_id = ? AND LOWER(COALESCE(blind_id, white_id)) <> ?${only.replace('%ID%', 'COALESCE(blind_id, white_id)')}`
      )
      .bind(d.jobId, now, d.enterpriseId, d.initiator, ...people)
      .run();
  }
  if (d.roles.includes('user')) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO whitedesk_harvest_targets (job_id, blind_id, role, alias, updated_at)
         SELECT ?, LOWER(user_blind_id), 'user', alias, ? FROM whitedesk_user_bindings
         WHERE enterprise_blind_id = ? AND status IN ('approved', 'active')
           AND LOWER(user_blind_id) <> ?${only.replace('%ID%', 'user_blind_id')}`
      )
      .bind(d.jobId, now, d.enterpriseId, d.initiator, ...people)
      .run();
  }
}

export async function handleHarvestRoutes(params: {
  request: Request;
  url: URL;
  env: HarvestEnv;
  corsHeaders: Record<string, string>;
  waitUntil: (p: Promise<unknown>) => void;
}): Promise<Response> {
  const { request, url, env, corsHeaders, waitUntil } = params;
  const json = (payload: Record<string, unknown>, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
  const fail = (status: number, error: string) => json({ success: false, error }, status);

  const db = env.DB;
  if (!db || !env.BUCKET) return fail(503, 'D1/R2 binding unavailable');
  const route = `${request.method} ${url.pathname.slice('/api/harvest/'.length)}`;

  let preReadBodyBytes: Uint8Array | undefined;
  if (request.method === 'POST') {
    if (Number(request.headers.get('Content-Length') || 0) > MAX_PART_BYTES) return fail(413, 'ERR_HARVEST_PART_TOO_LARGE');
    preReadBodyBytes = new Uint8Array(await request.arrayBuffer());
    if (preReadBodyBytes.byteLength > MAX_PART_BYTES) return fail(413, 'ERR_HARVEST_PART_TOO_LARGE');
  }
  const auth = await authenticateSignedRequest(request, db, preReadBodyBytes ? { preReadBodyBytes } : undefined);
  if (!auth.ok) return fail(auth.status, auth.error);
  const caller: AuthenticatedCaller = auth.caller;
  const now = Date.now();

  let body: any = {};
  if (request.method === 'POST' && route !== 'POST part') {
    try {
      body = JSON.parse(caller.rawBodyText || '{}') || {};
    } catch {
      return fail(400, 'Invalid JSON payload');
    }
  }
  const jobId = String((route === 'POST part' ? request.headers.get('x-harvest-job') : body.job_id) || url.searchParams.get('job_id') || '');

  /** The order, only for the person who gave it and still has the authority. */
  const ownJob = async () => {
    if (!caller.isActiveAdmin || (caller.role !== 'global_admin' && caller.role !== 'founder')) return null;
    const job = await db
      .prepare('SELECT * FROM whitedesk_harvest_jobs WHERE job_id = ? AND initiator_blind_id = ? AND expires_at > ?')
      .bind(jobId, caller.blindId, now)
      .first<any>();
    return job && job.enterprise_blind_id === caller.adminEnterpriseBlindId ? job : null;
  };
  /** A target stays a target after losing its role: that is exactly when its tickets must still be collected. */
  const ownTask = () =>
    db
      .prepare(
        `SELECT t.status, j.initiator_blind_id FROM whitedesk_harvest_targets t JOIN whitedesk_harvest_jobs j ON j.job_id = t.job_id
         WHERE t.job_id = ? AND t.blind_id = ? AND j.expires_at > ?`
      )
      .bind(jobId, caller.blindId, now)
      .first<{ status: string; initiator_blind_id: string }>();

  // ---- Global Admin ----
  if (route === 'POST start') {
    if (!caller.isActiveAdmin || (caller.role !== 'global_admin' && caller.role !== 'founder')) {
      return fail(403, 'ERR_HARVEST_FORBIDDEN');
    }
    const raw = String(body.directive || '');
    const d = raw.length <= 8192 ? parseDirective(raw) : null;
    if (!d || d.initiator !== caller.blindId || Math.abs(now - d.createdAt) > CLOCK_SKEW_MS) return fail(400, 'ERR_HARVEST_DIRECTIVE');
    // Only the own enterprise: a Founder has no authority inside a customer enterprise
    if (d.enterpriseId !== caller.adminEnterpriseBlindId) return fail(403, 'ERR_HARVEST_FORBIDDEN');
    if (
      computeBlindIdFromPublicKey(caller.publicKeyHex) !== d.initiator ||
      !verifyUtf8WithP256(raw, String(body.signature || ''), caller.publicKeyHex)
    ) {
      return fail(400, 'ERR_HARVEST_SIGNATURE');
    }
    const created = await db
      .prepare(
        `INSERT OR IGNORE INTO whitedesk_harvest_jobs
           (job_id, enterprise_blind_id, initiator_blind_id, initiator_pub_key, directive, signature, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(d.jobId, d.enterpriseId, d.initiator, caller.publicKeyHex, raw, String(body.signature), now, now + JOB_TTL_MS)
      .run();
    if (!created.meta?.changes) return fail(409, 'ERR_HARVEST_EXISTS');
    await insertTargets(db, d, now);
    const count = await db
      .prepare('SELECT COUNT(*) AS n FROM whitedesk_harvest_targets WHERE job_id = ?')
      .bind(d.jobId)
      .first<{ n: number }>();
    return json({ success: true, job_id: d.jobId, targets: Number(count?.n || 0), expires_at: now + JOB_TTL_MS });
  }

  // One request signals a limited number of phones; the app repeats it until `remaining` is 0
  if (route === 'POST signal') {
    if (!(await ownJob())) return fail(404, 'ERR_HARVEST_NOT_FOUND');
    if (body.again === true) {
      await db
        .prepare(
          `UPDATE whitedesk_harvest_targets SET signalled_at = 0
           WHERE job_id = ? AND status = 'waiting' AND signalled_at < ?`
        )
        .bind(jobId, now - 60_000)
        .run();
    }
    const { results } = await db
      .prepare(
        `SELECT blind_id FROM whitedesk_harvest_targets
         WHERE job_id = ? AND status = 'waiting' AND signalled_at = 0 ORDER BY role, blind_id LIMIT ?`
      )
      .bind(jobId, WAKE_BATCH)
      .all<{ blind_id: string }>();
    const ids = (results || []).map((r) => r.blind_id);
    if (ids.length > 0) {
      await db
        .prepare(`UPDATE whitedesk_harvest_targets SET signalled_at = ? WHERE job_id = ? AND blind_id IN (${ids.map(() => '?').join(',')})`)
        .bind(now, jobId, ...ids)
        .run();
      await signalPhones(env, ids);
    }
    const left = await db
      .prepare(`SELECT COUNT(*) AS n FROM whitedesk_harvest_targets WHERE job_id = ? AND status = 'waiting' AND signalled_at = 0`)
      .bind(jobId)
      .first<{ n: number }>();
    return json({ success: true, signalled: ids.length, remaining: Number(left?.n || 0) });
  }

  if (route === 'GET status') {
    const job = await ownJob();
    if (!job) return fail(404, 'ERR_HARVEST_NOT_FOUND');
    const [counts, devices, ready] = await Promise.all([
      db.prepare('SELECT status, COUNT(*) AS n FROM whitedesk_harvest_targets WHERE job_id = ? GROUP BY status').bind(jobId).all<any>(),
      db
        .prepare(
          `SELECT blind_id, role, alias, status FROM whitedesk_harvest_targets WHERE job_id = ?
           ORDER BY CASE status WHEN 'waiting' THEN 0 WHEN 'delivered' THEN 1 ELSE 2 END, role, alias LIMIT 200`
        )
        .bind(jobId)
        .all<any>(),
      db
        .prepare(`SELECT blind_id, role, parts, manifest FROM whitedesk_harvest_targets WHERE job_id = ? AND status = 'delivered' ORDER BY updated_at LIMIT 20`)
        .bind(jobId)
        .all<any>(),
    ]);
    const by: Record<string, number> = {};
    for (const r of counts.results || []) by[r.status] = Number(r.n);
    return json({
      success: true,
      job_id: jobId,
      expires_at: job.expires_at,
      waiting: by.waiting || 0,
      delivered: by.delivered || 0,
      collected: by.collected || 0,
      devices: devices.results || [],
      ready: ready.results || [],
    });
  }

  if (route === 'GET part') {
    const from = String(url.searchParams.get('from') || '');
    const index = Number(url.searchParams.get('index'));
    if (!(await ownJob()) || !BLIND_ID.test(from) || !Number.isInteger(index) || index < 0) return fail(404, 'ERR_HARVEST_NOT_FOUND');
    const object = await env.BUCKET.get(partKey(jobId, from, index));
    if (!object) return fail(404, 'ERR_HARVEST_PART_MISSING');
    return new Response(object.body, { headers: { ...corsHeaders, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }

  /** `ok: false` means the package could not be opened: the phone is asked to send it again. */
  if (route === 'POST ack') {
    const from = String(body.from || '');
    if (!(await ownJob()) || !BLIND_ID.test(from)) return fail(404, 'ERR_HARVEST_NOT_FOUND');
    const changed = await db
      .prepare(
        `UPDATE whitedesk_harvest_targets SET status = ?, parts = 0, manifest = NULL, signalled_at = ?, updated_at = ?
         WHERE job_id = ? AND blind_id = ? AND status = 'delivered'`
      )
      .bind(body.ok === false ? 'waiting' : 'collected', body.ok === false ? 0 : now, now, jobId, from)
      .run();
    if (changed.meta?.changes) await deleteFiles(env, `harvest/${jobId}/${from}/`);
    return json({ success: true });
  }

  // ---- Target phone ----
  if (route === 'GET tasks') {
    const { results } = await db
      .prepare(
        `SELECT j.job_id, j.directive, j.signature, j.initiator_pub_key, j.expires_at, t.role
         FROM whitedesk_harvest_targets t JOIN whitedesk_harvest_jobs j ON j.job_id = t.job_id
         WHERE t.blind_id = ? AND t.status = 'waiting' AND j.expires_at > ? ORDER BY j.created_at LIMIT 10`
      )
      .bind(caller.blindId, now)
      .all<any>();
    return json({ success: true, tasks: results || [] });
  }

  if (route === 'POST part') {
    const index = Number(request.headers.get('x-harvest-part'));
    if (!Number.isInteger(index) || index < 0 || index >= MAX_PARTS) return fail(400, 'ERR_HARVEST_PART_INDEX');
    const task = await ownTask();
    if (!task) return fail(404, 'ERR_HARVEST_NOT_FOUND');
    if (task.status !== 'waiting') return fail(409, 'ERR_HARVEST_ALREADY_DELIVERED');
    await env.BUCKET.put(partKey(jobId, caller.blindId, index), caller.rawBodyBytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: { uploader: caller.blindId },
    });
    return json({ success: true });
  }

  if (route === 'POST deliver') {
    const parts = Number(body.parts);
    const manifest = String(body.manifest || '');
    if (!Number.isInteger(parts) || parts < 0 || parts > MAX_PARTS || !manifest.startsWith('WD1:') || manifest.length > MAX_MANIFEST_CHARS) {
      return fail(400, 'ERR_HARVEST_MANIFEST');
    }
    const task = await ownTask();
    if (!task) return fail(404, 'ERR_HARVEST_NOT_FOUND');
    if (task.status !== 'waiting') return json({ success: true });
    // No parts: this phone has no ticket in scope, which is an answer too
    if (parts > 0 && !(await env.BUCKET.head(partKey(jobId, caller.blindId, parts - 1)))) return fail(409, 'ERR_HARVEST_PART_MISSING');
    const before = await countHarvestWork(db, task.initiator_blind_id);
    await db
      .prepare(
        `UPDATE whitedesk_harvest_targets SET status = 'delivered', parts = ?, manifest = ?, updated_at = ?
         WHERE job_id = ? AND blind_id = ? AND status = 'waiting'`
      )
      .bind(parts, manifest, now, jobId, caller.blindId)
      .run();
    // One signal is enough while other packages already wait: the Global Admin's phone collects all of them
    if (before.ready === 0) waitUntil(signalPhones(env, [task.initiator_blind_id]));
    return json({ success: true });
  }

  return fail(404, 'Not found');
}
