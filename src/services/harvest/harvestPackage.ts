import ReactNativeBlobUtil from 'react-native-blob-util';
import { bytesToUtf8, utf8ToBytes } from '@noble/ciphers/utils.js';
import type { HelpDeskMessage, HelpDeskTicket } from '../helpdesk/types';
import { keystoreTicketVault } from '../keystoreTicketVault';
import { deskVaultDb } from '../vaultEngine/deskDb';
import { packfileStore, parsePackSegUri, parsePackUri } from '../vaultEngine/packfileStore';
import { base64ToBytes } from '../vaultEngine/vaultKeys';
import type { HarvestDirective, HarvestRole } from './types';

/**
 * What a phone hands over: a stream of records, `[4B header length][4B body length][header JSON][body]`.
 * Attachments travel as raw bytes in slices, so no file is ever sent as base64 text or in one piece.
 */
export type HarvestRecord =
  | { k: 'ticket'; data: HelpDeskTicket }
  | { k: 'message'; data: HelpDeskMessage }
  | { k: 'file'; id: string; ticketId: string; messageId: string; name: string; mime: string; at: number; index: number; size: number };

export const FILE_SLICE_BYTES = 1024 * 1024;
const ALL_MESSAGES = 1_000_000;

const ROOT_ALIASES = new Set(['blind_thewhite_root', 'thewhite']);

type Scope = Pick<HarvestDirective, 'enterpriseId' | 'unitId' | 'appId'>;

export function isTicketInScope(t: HelpDeskTicket, d: Scope, role: HarvestRole): boolean {
  const ent = String(t.enterprise_blind_id || '').trim();
  const unaddressed = !ent || ent === 'default';
  const isRoot = ROOT_ALIASES.has(ent.toLowerCase()) && d.enterpriseId.startsWith('blind_');
  // A user can belong to another enterprise too: a ticket without an enterprise is handed over only by an admin
  if (unaddressed ? role !== 'admin' : !isRoot && ent !== d.enterpriseId) return false;
  if (d.unitId && t.unit_id && t.unit_id !== 'default' && t.unit_id !== d.unitId) return false;
  if (d.appId && t.app_id && t.app_id !== d.appId) return false;
  return true;
}

function looksLikeBase64Text(bytes: Uint8Array): boolean {
  if (bytes.length < 100) return false;
  for (let i = 0; i < 100; i++) {
    const c = bytes[i];
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 43 || c === 47 || c === 61;
    if (!ok) return false;
  }
  return true;
}

/** Streams the plain bytes of an attachment, however the vault stores it. Returns false when the phone has no copy. */
export async function readAttachment(data: string, onBytes: (b: Uint8Array) => Promise<void>): Promise<boolean> {
  const value = (data || '').trim();
  if (!value) return false;
  const seg = parsePackSegUri(value);
  if (seg) {
    const segments = await deskVaultDb.getAttachmentSegments(seg.attId);
    if (segments.length === 0) return false;
    await packfileStore.streamDecryptedSegments(
      segments.map((s) => ({
        segmentIndex: s.segment_index,
        packId: s.pack_id,
        byteOffset: s.byte_offset,
        byteLength: s.byte_length,
      })),
      (chunk) => onBytes(chunk)
    );
    return true;
  }
  const pack = parsePackUri(value);
  if (pack) {
    await onBytes(await packfileStore.readDecryptedBytes(pack.packId, pack.byteOffset, pack.byteLength));
    return true;
  }
  if (value.startsWith('file://')) {
    const path = value.slice('file://'.length);
    if (!(await ReactNativeBlobUtil.fs.exists(path))) return false;
    const bytes = base64ToBytes(await ReactNativeBlobUtil.fs.readFile(path, 'base64'));
    // Files written by old app versions hold base64 text
    await onBytes(looksLikeBase64Text(bytes) ? base64ToBytes(bytesToUtf8(bytes)) : bytes);
    return true;
  }
  if (/^https?:/i.test(value)) return false;
  if (value.startsWith('{') || value.startsWith('[')) {
    await onBytes(utf8ToBytes(value));
    return true;
  }
  await onBytes(base64ToBytes(value.replace(/^data:[^;]+;base64,/, '')));
  return true;
}

export function listFiles(m: HelpDeskMessage): { data: string; name: string; type: string }[] {
  const plain = (a: any) => ({ data: a.data || '', name: a.name || '', type: a.mimeType || a.type || '' });
  if (Array.isArray(m.attachments) && m.attachments.length > 0) return m.attachments.map(plain);
  if (!m.attachment_data && !m.attachment_name) return [];
  if (m.attachment_type === 'multi') {
    try {
      const list = JSON.parse(String(m.attachment_data || ''));
      if (Array.isArray(list)) return list.map(plain);
    } catch {}
  }
  return [{ data: m.attachment_data || '', name: m.attachment_name || '', type: m.attachment_type || '' }];
}

export function withoutBytes<T extends { attachment_data?: string | null; attachments?: any[] }>(x: T): T {
  const copy: any = { ...x, attachment_data: null, thumb_data_uri: undefined };
  if (Array.isArray(x.attachments)) copy.attachments = x.attachments.map((a) => ({ ...a, data: '' }));
  return copy;
}

export type EmitRecord = (record: HarvestRecord, body?: Uint8Array) => Promise<void>;

/** Emits one ticket with everything this phone knows about it. */
export async function emitTicket(ticket: HelpDeskTicket, emit: EmitRecord): Promise<void> {
  await emit({ k: 'ticket', data: withoutBytes(ticket) });
  // The window read does not fill the RAM cache with every conversation of the phone
  for (const m of await keystoreTicketVault.getMessagesWindow(ticket.id, ALL_MESSAGES)) {
    await emit({ k: 'message', data: withoutBytes({ ...m, ticket_id: ticket.id }) });
    const files = listFiles(m);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const base = {
        k: 'file' as const,
        id: `${m.id}#${i}`,
        ticketId: ticket.id,
        messageId: m.id,
        name: f.name,
        mime: f.type,
        at: m.created_at,
      };
      let index = 0;
      let size = 0;
      let failed: unknown = null;
      const sendSlices = async (bytes: Uint8Array) => {
        for (let o = 0; o < bytes.length; o += FILE_SLICE_BYTES) {
          const slice = bytes.subarray(o, Math.min(o + FILE_SLICE_BYTES, bytes.length));
          size += slice.length;
          try {
            await emit({ ...base, index, size }, slice);
          } catch (e) {
            failed = e; // the upload stopped, not the file
            throw e;
          }
          index++;
        }
      };
      try {
        await readAttachment(f.data, sendSlices);
      } catch (e) {
        if (failed) throw failed;
        console.warn('[harvest] attachment could not be read:', m.id, e);
      }
      // The name stays visible even when this phone has no copy of the file
      if (index === 0) await emit({ ...base, index: 0, size: 0 });
    }
  }
}

/** Tickets of this phone that belong to the order, always in the same sequence. */
export async function listTicketsInScope(d: Scope, role: HarvestRole): Promise<HelpDeskTicket[]> {
  const all = await keystoreTicketVault.getTickets(true);
  return all.filter((t) => isTicketInScope(t, d, role)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const EMPTY = new Uint8Array(0);

export function encodeRecord(record: HarvestRecord, body: Uint8Array = EMPTY): Uint8Array {
  const head = utf8ToBytes(JSON.stringify(record));
  const out = new Uint8Array(8 + head.length + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, head.length);
  view.setUint32(4, body.length);
  out.set(head, 8);
  out.set(body, 8 + head.length);
  return out;
}

export interface DecodedRecord {
  record: HarvestRecord;
  body: Uint8Array;
}

/** Throws on a damaged part; nothing of it is stored then. */
export function decodeRecords(bytes: Uint8Array): DecodedRecord[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: DecodedRecord[] = [];
  let o = 0;
  while (o < bytes.length) {
    const head = o + 8 <= bytes.length ? view.getUint32(o) : 0;
    const body = o + 8 <= bytes.length ? view.getUint32(o + 4) : 0;
    const end = o + 8 + head + body;
    if (head === 0 || end > bytes.length) throw new Error('ERR_HARVEST_PART_DAMAGED');
    out.push({
      record: JSON.parse(bytesToUtf8(bytes.subarray(o + 8, o + 8 + head))) as HarvestRecord,
      body: bytes.subarray(o + 8 + head, end),
    });
    o = end;
  }
  return out;
}
