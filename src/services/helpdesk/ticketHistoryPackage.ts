import { keystoreTicketVault } from '../keystoreTicketVault';
import { listFiles, readAttachment, withoutBytes } from '../harvest/harvestPackage';
import { bytesToBase64 } from '../vaultEngine/vaultKeys';
import type { HelpDeskMessage } from './types';

/**
 * The whole conversation of one ticket, for the admin who gets it next.
 * Files are not on the server any more once the first admin received them, so they are packed again from this phone.
 */
export interface TicketHistory {
  messages: HelpDeskMessage[];
  /** JSON text with the files, or null when there are none */
  files: string | null;
}

type PackedFiles = { files: Record<string, string[]> };

/** A stored attachment as base64 (or as its JSON text), however the vault keeps it. */
export async function readAsText(data: string): Promise<string> {
  const value = data.trim();
  if (value.startsWith('{') || value.startsWith('[')) return value;
  const parts: Uint8Array[] = [];
  await readAttachment(value, async (b) => {
    parts.push(b.slice());
  });
  const whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    whole.set(p, at);
    at += p.length;
  }
  return whole.length > 0 ? bytesToBase64(whole) : '';
}

export async function packTicketHistory(ticketId: string): Promise<TicketHistory> {
  const all = (await keystoreTicketVault.getMessages(ticketId)).filter((m) => !m.is_whisper && m.visibility_level !== 'whisper');
  const packed: PackedFiles = { files: {} };
  const messages: HelpDeskMessage[] = [];
  for (const m of all) {
    const files = listFiles(m);
    const list: string[] = [];
    for (const f of files) {
      try {
        list.push(await readAsText(f.data));
      } catch (e) {
        console.warn('[ticketHistory] attachment could not be read:', m.id, e);
        list.push('');
      }
    }
    if (list.some(Boolean)) packed.files[m.id] = list;
    const copy = withoutBytes(m);
    if (m.attachment_type === 'multi' && !copy.attachments?.length) {
      copy.attachments = files.map((f) => ({ name: f.name, type: f.type, data: '' }));
    }
    messages.push(copy);
  }
  return { messages, files: Object.keys(packed.files).length > 0 ? JSON.stringify(packed) : null };
}

/** Puts the files back into the messages. */
export function unpackTicketHistory(messages: HelpDeskMessage[], files?: string | null): HelpDeskMessage[] {
  let packed: PackedFiles['files'] = {};
  try {
    packed = files ? (JSON.parse(files) as PackedFiles).files || {} : {};
  } catch {}
  return messages.map((m) => {
    const list = packed[m.id];
    if (!list) return m;
    const copy: HelpDeskMessage = { ...m };
    if (Array.isArray(m.attachments)) copy.attachments = m.attachments.map((a, i) => ({ ...a, data: list[i] || '' }));
    copy.attachment_data = m.attachment_type === 'multi' ? JSON.stringify(copy.attachments || []) : list[0] || null;
    return copy;
  });
}

/** Keeps what this phone already has (for example internal notes) and adds only what is new. */
export async function mergeTicketMessages(ticketId: string, incoming: HelpDeskMessage[]): Promise<void> {
  const have = await keystoreTicketVault.getMessages(ticketId);
  const known = new Set(have.map((m) => m.id));
  const fresh = incoming.filter((m) => m && m.id && !known.has(m.id));
  if (fresh.length === 0) return;
  await keystoreTicketVault.saveMessages(
    ticketId,
    [...have, ...fresh].sort((a, b) => a.created_at - b.created_at)
  );
}
