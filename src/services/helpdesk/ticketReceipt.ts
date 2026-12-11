import { CryptoService } from '../cryptoService';
import { computeBlindIdFromPublicKey, sha256Hex, signUtf8WithP256, verifyUtf8WithP256 } from '../../whitedesk-sdk/core/wdEnvelopeCrypto';
import type { HelpDeskMessage, HelpDeskTicket, TicketReceipt, TicketReceiptSignature } from './types';

/**
 * Closing receipt: a hash of the conversation both sides can see, signed by each phone with its own key.
 * The other side never trusts the hash it receives. It calculates it from its own messages and signs only if both are equal.
 */
const VERSION = 'WD-RECEIPT-1';

/** Text messages the customer sees. Notes, whispers and system lines exist only on the admin side. */
export function receiptMessages(messages: HelpDeskMessage[]): HelpDeskMessage[] {
  return messages
    .filter(
      (m) =>
        !m.is_internal &&
        !m.is_whisper &&
        m.visibility_level !== 'internal' &&
        m.visibility_level !== 'whisper' &&
        m.sender_white_id !== 'system' &&
        m.sender_blind_id !== 'blind_system'
    )
    .sort((a, b) => Number(a.created_at) - Number(b.created_at) || (a.id < b.id ? -1 : 1));
}

export const hashMessage = (m: HelpDeskMessage): string =>
  sha256Hex([m.id, String(m.sender_blind_id || m.sender_white_id || '').toLowerCase(), Number(m.created_at), m.message || ''].join('|'));

const rootOf = (messages: HelpDeskMessage[]): string => sha256Hex(messages.map(hashMessage).join(''));

export const receiptText = (r: Pick<TicketReceipt, 'ticket_id' | 'enterprise_blind_id' | 'closed_at' | 'message_count' | 'root'>): string =>
  [VERSION, r.ticket_id, r.enterprise_blind_id, r.closed_at, r.message_count, r.root].join('|');

async function sign(text: string): Promise<TicketReceiptSignature> {
  const id = await CryptoService.ensureDeviceIdentity();
  return {
    blind_id: computeBlindIdFromPublicKey(id.publicKeyHex).toLowerCase(),
    public_key: id.publicKeyHex,
    signature: signUtf8WithP256(text, id.privateKeyHex),
  };
}

export function isSignedBy(receipt: TicketReceipt, signature: TicketReceiptSignature | null | undefined, blindId: string): boolean {
  try {
    return Boolean(
      signature &&
        signature.blind_id === blindId &&
        computeBlindIdFromPublicKey(signature.public_key).toLowerCase() === blindId &&
        verifyUtf8WithP256(receiptText(receipt), signature.signature, signature.public_key)
    );
  } catch {
    return false;
  }
}

export async function createReceipt(ticket: HelpDeskTicket, messages: HelpDeskMessage[], closedAt: number): Promise<TicketReceipt> {
  const visible = receiptMessages(messages);
  const body = {
    ticket_id: ticket.id,
    enterprise_blind_id: ticket.enterprise_blind_id || 'default',
    closed_at: closedAt,
    message_count: visible.length,
    root: rootOf(visible),
  };
  return { ...body, signatures: [await sign(receiptText(body))], state: 'waiting' };
}

/** Checks the receipt of the side that closed the ticket. Returns null when it is not from the sender or is older news. */
export async function countersignReceipt(
  ticket: HelpDeskTicket,
  messages: HelpDeskMessage[],
  incoming: TicketReceipt,
  senderBlindId: string
): Promise<TicketReceipt | null> {
  if (!incoming || incoming.ticket_id !== ticket.id || !Number(incoming.closed_at)) return null;
  const theirs = incoming.signatures?.find((s) => s.blind_id === senderBlindId);
  if (!theirs || !isSignedBy(incoming, theirs, senderBlindId)) return null;
  // Both sides closed at the same moment: the earlier closing counts on both phones
  if (ticket.receipt && ticket.receipt.closed_at <= incoming.closed_at) return null;
  const visible = receiptMessages(messages);
  const same = visible.length === incoming.message_count && rootOf(visible) === incoming.root;
  return {
    ticket_id: incoming.ticket_id,
    enterprise_blind_id: incoming.enterprise_blind_id,
    closed_at: Number(incoming.closed_at),
    message_count: incoming.message_count,
    root: incoming.root,
    signatures: same ? [theirs, await sign(receiptText(incoming))] : [theirs],
    state: same ? 'verified' : 'mismatch',
  };
}

/** File for the user: the receipt and the hash of each message, so anybody with the conversation can check it. */
export function receiptFile(receipt: TicketReceipt, messages: HelpDeskMessage[]): string {
  return JSON.stringify(
    {
      version: VERSION,
      ...receipt,
      signed_text: receiptText(receipt),
      messages: receiptMessages(messages).map((m) => ({ id: m.id, created_at: m.created_at, sha256: hashMessage(m) })),
    },
    null,
    2
  );
}
