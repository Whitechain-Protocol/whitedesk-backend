import {
  csprngHex,
  decryptAttachmentBytesFastAsync,
  openAndVerifySignedRelayMessage,
  signUtf8WithP256,
} from '../../whitedesk-sdk/core/wdEnvelopeCrypto';
import { CryptoService } from '../cryptoService';
import { signedApiFetch, WHITEDESK_BACKEND_URL } from '../helpdesk/db';
import { STORAGE_KEYS } from '../helpdesk/types';
import { SafeSecureStore } from '../storageService';
import { HarvestDb } from './harvestDb';
import { DecodedRecord, decodeRecords, emitTicket, listTicketsInScope } from './harvestPackage';
import type { HarvestCounts, HarvestDevice, HarvestDirective, HarvestManifest, HarvestProgress, HarvestRole, HarvestScope } from './types';

/**
 * Global Admin side of the Federal Data Harvest:
 * sign the order -> the server signals the phones -> they upload sealed packages to R2 -> this phone downloads them,
 * stores them in a new SQLite database and confirms -> the server deletes the package from R2.
 */
const DOWNLOAD_TIMEOUT_MS = 120_000;

interface StatusResponse {
  waiting: number;
  delivered: number;
  collected: number;
  devices: HarvestDevice[];
  ready: { blind_id: string; role: HarvestRole; parts: number; manifest: string }[];
}

const post = <T = any>(path: string, body: Record<string, unknown>, timeoutMs = 30_000) =>
  signedApiFetch<T>(path, { method: 'POST', body, timeoutMs });

async function downloadPart(jobId: string, from: string, index: number): Promise<Uint8Array> {
  const url = `${WHITEDESK_BACKEND_URL}/api/harvest/part?job_id=${jobId}&from=${from}&index=${index}`;
  const headers = await CryptoService.buildSignedHeaders('GET', url, null);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { ...headers }, signal: abort.signal });
    if (res.status === 404) throw new Error('ERR_HARVEST_PART_MISSING');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/** The package itself is unusable, so the phone has to send it again. Anything else is tried again later. */
const isDamaged = (e: any) => /^ERR_HARVEST_(PART_MISSING|PART_DAMAGED|PACKAGE)/.test(String(e?.message || ''));

let queue: Promise<unknown> = Promise.resolve();
/** Screen and silent signal can ask at the same moment: packages are collected one after the other. */
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

async function storePackage(db: HarvestDb, pkg: StatusResponse['ready'][number]): Promise<void> {
  const own = await CryptoService.ensureDeviceIdentity();
  const opened = openAndVerifySignedRelayMessage({
    ownBlindId: own.blindId,
    ownPrivateKeyHex: own.privateKeyHex,
    envelope: pkg.manifest,
    expectedTicketId: db.jobId,
  });
  if (!opened || opened.senderBlindId !== pkg.blind_id) throw new Error('ERR_HARVEST_PACKAGE_SIGNATURE');
  const manifest = JSON.parse(opened.body) as HarvestManifest;
  if (manifest.parts !== pkg.parts) throw new Error('ERR_HARVEST_PACKAGE_PARTS');
  for (let i = 0; i < manifest.parts; i++) {
    const plain = await decryptAttachmentBytesFastAsync(await downloadPart(db.jobId, pkg.blind_id, i), manifest.fileKeyHex);
    if (!plain) throw new Error('ERR_HARVEST_PART_DAMAGED');
    db.store(decodeRecords(plain), pkg.blind_id);
    await new Promise((r) => setTimeout(r, 0));
  }
  db.markSource(pkg.blind_id, pkg.role, manifest);
}

/** The Global Admin's own tickets go straight into the database. */
async function storeOwnTickets(db: HarvestDb, d: HarvestDirective): Promise<void> {
  const counts: HarvestCounts = { tickets: 0, messages: 0, attachments: 0, bytes: 0 };
  for (const ticket of await listTicketsInScope(d, 'admin')) {
    const records: DecodedRecord[] = [];
    await emitTicket(ticket, async (record, body) => {
      if (record.k === 'ticket') counts.tickets++;
      else if (record.k === 'message') counts.messages++;
      else if (record.index === 0) counts.attachments++;
      records.push({ record, body: body || new Uint8Array(0) });
    });
    db.store(records, d.initiator);
    await new Promise((r) => setTimeout(r, 0));
  }
  db.markSource(d.initiator, 'admin', counts);
}

async function signalPhones(jobId: string, again: boolean): Promise<void> {
  for (let i = 0, remaining = 1; remaining > 0 && i < 1000; i++) {
    const res = await post<{ remaining: number }>('/api/harvest/signal', { job_id: jobId, again: again && i === 0 });
    if (!res.ok) return; // the phones also ask once a day
    remaining = Number(res.data?.remaining || 0);
  }
}

async function start(scope: HarvestScope, personAlias: string | null): Promise<{ jobId: string; targets: number }> {
  const own = await CryptoService.ensureDeviceIdentity();
  const directive: HarvestDirective = {
    v: 1,
    jobId: `fdh_${Date.now().toString(36)}_${csprngHex(8)}`,
    enterpriseId: scope.enterpriseId,
    initiator: own.blindId,
    roles: scope.roles,
    unitId: scope.unitId,
    appId: scope.appId,
    people: scope.people?.length ? scope.people : null,
    createdAt: Date.now(),
  };
  const raw = JSON.stringify(directive);
  const res = await post<{ targets: number; expires_at: number }>('/api/harvest/start', {
    directive: raw,
    signature: signUtf8WithP256(raw, own.privateKeyHex),
  });
  if (!res.ok || !res.data) throw new Error(res.offline ? 'ERR_OFFLINE' : res.error || `HTTP ${res.status}`);

  const db = await HarvestDb.open(directive.jobId);
  db.begin(scope, personAlias, Number(res.data.expires_at));
  await signalPhones(directive.jobId, false);
  if (!directive.people) await oneAtATime(() => storeOwnTickets(db, directive));
  return { jobId: directive.jobId, targets: Number(res.data.targets || 0) };
}

/** The enterprise in which this person is a Global Admin, not the one a screen happens to show. */
async function ownEnterprise(): Promise<{ enterpriseId: string; enterpriseName: string }> {
  const enterpriseId = await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID);
  if (!enterpriseId) throw new Error('ERR_HARVEST_FORBIDDEN');
  return { enterpriseId, enterpriseName: (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME)) || '' };
}

export const federalHarvestService = {
  async startHarvest(scope: Pick<HarvestScope, 'roles' | 'unitId' | 'appId'>): Promise<{ jobId: string; targets: number }> {
    return start({ ...scope, ...(await ownEnterprise()) }, null);
  },

  /**
   * Before an admin loses the authority, the tickets on that phone are requested. The order stays valid after the
   * removal, so the phone delivers even if it is switched off now. Never blocks the removal.
   */
  async startFinalHarvest(adminBlindId: string, alias: string | null): Promise<boolean> {
    try {
      const { targets } = await start(
        { roles: ['admin'], ...(await ownEnterprise()), unitId: null, appId: null, people: [adminBlindId] },
        alias || adminBlindId.slice(0, 12)
      );
      return targets > 0;
    } catch (e) {
      console.warn('[harvest] final harvest could not start:', e);
      return false;
    }
  },

  /** Asks the phones again that have not delivered yet. */
  signalAgain: (jobId: string) => signalPhones(jobId, true),

  /** Downloads every package that is ready and tells which phones are still missing. */
  collect(jobId: string, onStored?: (p: HarvestProgress) => void): Promise<HarvestProgress> {
    return oneAtATime(async () => {
      const db = await HarvestDb.open(jobId);
      const path = `/api/harvest/status?job_id=${jobId}`;
      const postponed = new Set<string>();
      for (;;) {
        const res = await signedApiFetch<StatusResponse>(path, { skipEtagCache: true, timeoutMs: 15_000 });
        if (!res.ok || !res.data) throw new Error(res.offline ? 'ERR_OFFLINE' : res.error || `HTTP ${res.status}`);
        const { waiting, delivered, collected, devices, ready } = res.data;
        const progress: HarvestProgress = { jobId, waiting, delivered, collected, devices, totals: db.totals() };
        if (waiting + delivered === 0) db.finish();
        onStored?.(progress);

        const pkg = ready.find((r) => !postponed.has(r.blind_id));
        if (!pkg) return progress;
        let ok = true;
        try {
          await storePackage(db, pkg);
        } catch (e) {
          console.warn('[harvest] package could not be stored:', e);
          if (!isDamaged(e)) throw e;
          ok = false;
        }
        const ack = await post('/api/harvest/ack', { job_id: jobId, from: pkg.blind_id, ok });
        if (!ok) await signalPhones(jobId, false);
        if (!ack.ok || !ok) postponed.add(pkg.blind_id);
      }
    });
  },

  /** Collects for every harvest whose phones have not all delivered. Returns true when nothing failed. */
  async collectAll(): Promise<boolean> {
    let ok = true;
    for (const jobId of await HarvestDb.listJobIds()) {
      const db = await HarvestDb.open(jobId);
      if (!db.isOpen()) continue;
      try {
        await this.collect(jobId);
      } catch (e: any) {
        // The order expired or the authority is gone: trying again would change nothing
        if (String(e?.message).includes('ERR_HARVEST_NOT_FOUND')) continue;
        ok = false;
        console.warn('[harvest] collecting will be tried again:', e);
      }
    }
    return ok;
  },

  /** The harvest of the whole enterprise that still waits for phones, if there is one. */
  async findOpenHarvest(): Promise<string | null> {
    for (const jobId of await HarvestDb.listJobIds()) {
      const db = await HarvestDb.open(jobId);
      if (db.isOpen() && !db.summary()?.personAlias) return jobId;
    }
    return null;
  },
};
