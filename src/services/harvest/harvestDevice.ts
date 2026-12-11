import {
  computeBlindIdFromPublicKey,
  encryptAttachmentBytesFastAsync,
  generateAttachmentKeyHex,
  sealSignedRelayMessage,
  verifyUtf8WithP256,
} from '../../whitedesk-sdk/core/wdEnvelopeCrypto';
import { CryptoService } from '../cryptoService';
import { signedApiFetch } from '../helpdesk/db';
import { SafeSecureStore } from '../storageService';
import { emitTicket, encodeRecord, listTicketsInScope } from './harvestPackage';
import type { HarvestCounts, HarvestDirective, HarvestManifest, HarvestRole } from './types';

/**
 * Target phone: checks the signed order of the Global Admin, seals the tickets of that enterprise for that person
 * alone and uploads them. Nothing on this phone is changed or deleted.
 */
const PART_BYTES = 2 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 120_000;
const STATE_KEY = 'whitedesk_harvest_upload';

export interface HarvestTask {
  job_id: string;
  directive: string;
  signature: string;
  initiator_pub_key: string;
  expires_at: number;
  role: HarvestRole;
}

/** A large archive continues where it stopped when the app is closed halfway. */
interface UploadState extends HarvestCounts {
  jobId: string;
  fileKeyHex: string;
  parts: number;
  lastTicketId: string;
}

export function verifyHarvestTask(task: HarvestTask, ownBlindId: string): HarvestDirective | null {
  try {
    const d = JSON.parse(task.directive) as HarvestDirective;
    if (d.v !== 1 || d.jobId !== task.job_id || !d.enterpriseId || d.initiator === ownBlindId) return null;
    if (computeBlindIdFromPublicKey(task.initiator_pub_key) !== d.initiator) return null;
    if (!verifyUtf8WithP256(task.directive, task.signature, task.initiator_pub_key)) return null;
    if (!d.roles.includes(task.role) || (d.people && !d.people.includes(ownBlindId))) return null;
    return d;
  } catch {
    return null;
  }
}

async function readState(jobId: string): Promise<UploadState> {
  try {
    const s = JSON.parse((await SafeSecureStore.getItemAsync(STATE_KEY)) || 'null') as UploadState | null;
    if (s?.jobId === jobId) return s;
  } catch {}
  return { jobId, fileKeyHex: generateAttachmentKeyHex(), parts: 0, lastTicketId: '', tickets: 0, messages: 0, attachments: 0, bytes: 0 };
}

async function deliver(task: HarvestTask, d: HarvestDirective): Promise<void> {
  const own = await CryptoService.ensureDeviceIdentity();
  const state = await readState(d.jobId);
  let chunks: Uint8Array[] = [];
  let chunkBytes = 0;

  const upload = async () => {
    if (chunkBytes === 0) return;
    const plain = new Uint8Array(chunkBytes);
    let o = 0;
    for (const chunk of chunks) {
      plain.set(chunk, o);
      o += chunk.length;
    }
    chunks = [];
    chunkBytes = 0;
    const res = await signedApiFetch('/api/harvest/part', {
      method: 'POST',
      rawBytes: await encryptAttachmentBytesFastAsync(plain, state.fileKeyHex),
      headers: { 'X-Harvest-Job': d.jobId, 'X-Harvest-Part': String(state.parts) },
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`);
    state.parts++;
    // Encryption runs on the same thread as the screen
    await new Promise((r) => setTimeout(r, 0));
  };

  for (const ticket of await listTicketsInScope(d, task.role)) {
    if (ticket.id <= state.lastTicketId) continue;
    await emitTicket(ticket, async (record, body) => {
      if (record.k === 'ticket') state.tickets++;
      else if (record.k === 'message') state.messages++;
      else {
        if (record.index === 0) state.attachments++;
        state.bytes += body?.length || 0;
      }
      const bytes = encodeRecord(record, body);
      if (chunkBytes > 0 && chunkBytes + bytes.length > PART_BYTES) await upload();
      chunks.push(bytes);
      chunkBytes += bytes.length;
    });
    if (chunkBytes > PART_BYTES / 2) {
      await upload();
      state.lastTicketId = ticket.id;
      await SafeSecureStore.setItemAsync(STATE_KEY, JSON.stringify(state));
    }
  }
  await upload();

  const { tickets, messages, attachments, bytes, parts, fileKeyHex } = state;
  const manifest: HarvestManifest = { v: 1, fileKeyHex, parts, tickets, messages, attachments, bytes };
  const res = await signedApiFetch('/api/harvest/deliver', {
    method: 'POST',
    body: {
      job_id: d.jobId,
      parts,
      manifest: sealSignedRelayMessage({
        ticketId: d.jobId,
        msgId: `${d.jobId}_${own.blindId.slice(-8)}`,
        senderPrivateKeyHex: own.privateKeyHex,
        senderPublicKeyHex: own.publicKeyHex,
        recipientBlindId: d.initiator,
        recipientPublicKeyHex: task.initiator_pub_key,
        body: JSON.stringify(manifest),
      }),
    },
    timeoutMs: 20_000,
  });
  // 409: the uploaded parts are not complete on the server, the next attempt starts over
  if (res.ok || res.status === 409) await SafeSecureStore.deleteItemAsync(STATE_KEY);
  if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`);
}

/** Returns true when no order waits any more. */
export async function answerHarvestOrders(): Promise<boolean> {
  const own = await CryptoService.ensureDeviceIdentity();
  const res = await signedApiFetch<{ tasks?: HarvestTask[] }>('/api/harvest/tasks', { skipEtagCache: true, timeoutMs: 15_000 });
  if (!res.ok || !Array.isArray(res.data?.tasks)) return false;
  let done = true;
  for (const task of res.data!.tasks!) {
    const directive = verifyHarvestTask(task, own.blindId);
    if (!directive) {
      console.warn('[harvest] order refused, signature or target does not match:', task.job_id);
      continue;
    }
    try {
      await deliver(task, directive);
    } catch (e) {
      done = false;
      console.warn('[harvest] delivery will be tried again:', e);
    }
  }
  return done;
}
