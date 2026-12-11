import { SafeSecureStore } from '../storageService';
import { csprngHex } from '../../whitedesk-sdk/core/wdEnvelopeCrypto';

/**
 * Tickets and replies that have not left this phone yet, or that nobody fetched before the server deleted them.
 * Only ids are kept here; the text stays in the vault. Every synchronisation tries again.
 */
interface OutboxEntry {
  ticketId: string;
  messageId: string;
  /** `waiting`: not on the server · `expired`: deleted there unread · `resent`: sent once more after that */
  state: 'waiting' | 'expired' | 'resent';
  since: number;
}
export type ResendResult = 'sent' | 'failed' | 'gone';

const STORE_KEY = 'wd_ticket_outbox';
const KEEP_MS = 30 * 24 * 60 * 60_000;
const RETRY_EVERY_MS = 2 * 60_000;

const sendingNow = new Set<string>();
const lastTry = new Map<string, number>();
let shown = new Map<string, OutboxEntry['state']>();
let queue: Promise<unknown> = Promise.resolve();
let resend: ((ticketId: string, messageId: string) => Promise<ResendResult>) | null = null;

async function read(): Promise<OutboxEntry[]> {
  try {
    const list = JSON.parse((await SafeSecureStore.getItemAsync(STORE_KEY)) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** One change after the other, so two replies at the same moment do not overwrite each other. */
function change(edit: (list: OutboxEntry[]) => OutboxEntry[]): Promise<void> {
  const step = queue.then(async () => {
    const list = edit(await read());
    if (list.length > 0) await SafeSecureStore.setItemAsync(STORE_KEY, JSON.stringify(list));
    else await SafeSecureStore.deleteItemAsync(STORE_KEY);
    shown = new Map(list.map((e) => [e.messageId, e.state]));
  });
  queue = step.catch((e) => console.warn('[ticketOutbox] not stored:', e));
  return step;
}

const without = (messageId: string) => (list: OutboxEntry[]) => list.filter((e) => e.messageId !== messageId);

export const ticketOutbox = {
  /** The server returns this id when the message expired unread. */
  relayId: (messageId: string): string => `${messageId}.${csprngHex(6)}`,

  onResend(fn: (ticketId: string, messageId: string) => Promise<ResendResult>): void {
    resend = fn;
  },

  /** Written down before sending: the app may be closed in between. */
  async run(ticketId: string, messageId: string, send: () => Promise<boolean>): Promise<boolean> {
    sendingNow.add(messageId);
    try {
      await change((list) =>
        list.some((e) => e.messageId === messageId) ? list : [...list, { ticketId, messageId, state: 'waiting', since: Date.now() }]
      );
      const ok = await send();
      if (ok) {
        await change((list) =>
          list.flatMap((e): OutboxEntry[] => {
            if (e.messageId !== messageId) return [e];
            return e.state === 'waiting' ? [] : [{ ...e, state: 'resent' }];
          })
        );
      }
      return ok;
    } finally {
      lastTry.set(messageId, Date.now());
      sendingNow.delete(messageId);
    }
  },

  /** The server deleted this message because nobody fetched it in time. */
  async expired(ticketId: string, relayId: string): Promise<void> {
    const messageId = relayId.split('.')[0];
    lastTry.delete(messageId);
    await change((list) => [...without(messageId)(list), { ticketId, messageId, state: 'expired', since: Date.now() }]);
  },

  /** Returns true when something was sent or given up. */
  async flush(now: number = Date.now()): Promise<boolean> {
    if (!resend) return false;
    let changed = false;
    const list = await read();
    shown = new Map(list.map((e) => [e.messageId, e.state]));
    for (const e of list) {
      if (sendingNow.has(e.messageId)) continue;
      if (now - e.since > KEEP_MS) {
        await change(without(e.messageId));
        continue;
      }
      if (e.state === 'resent' || now - (lastTry.get(e.messageId) || 0) < RETRY_EVERY_MS) continue;
      let result: ResendResult = 'failed';
      try {
        result = await resend(e.ticketId, e.messageId);
      } catch (err) {
        console.warn('[ticketOutbox] resend failed:', e.messageId, err);
      }
      if (result === 'gone') await change(without(e.messageId));
      if (result !== 'failed') changed = true;
    }
    return changed;
  },

  /** For the line below a message. */
  stateOf(messageId: string): 'waiting' | 'resent' | null {
    if (sendingNow.has(messageId)) return null;
    const state = shown.get(messageId);
    return !state ? null : state === 'resent' ? 'resent' : 'waiting';
  },
};
