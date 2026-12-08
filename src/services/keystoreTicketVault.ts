import ReactNativeBlobUtil from 'react-native-blob-util';
import type { HelpDeskTicket, HelpDeskMessage } from './helpDeskService';
import { deskVaultDb, type AttachmentRowRecord } from './vaultEngine/deskDb';
import { packfileStore, type PackSegmentRef } from './vaultEngine/packfileStore';
import { base64ToBytes } from './vaultEngine/vaultKeys';
import { ensureLegacyVaultsMigrated } from './vaultEngine/vaultMigration';

function isImageAttachment(name?: string | null, type?: string | null, mime?: string | null): boolean {
  const n = (name || '').toLowerCase();
  const m = (mime || '').toLowerCase();
  return (
    type === 'image' ||
    m.startsWith('image/') ||
    n.endsWith('.jpg') ||
    n.endsWith('.jpeg') ||
    n.endsWith('.png') ||
    n.endsWith('.webp') ||
    n.endsWith('.gif')
  );
}

function guessMime(name?: string | null, type?: string | null): string {
  const n = (name || '').toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.gif')) return 'image/gif';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (type === 'image') return 'image/jpeg';
  return 'application/octet-stream';
}

class KeystoreTicketVault {
  private inMemoryTicketsCache: HelpDeskTicket[] | null = null;
  private inMemoryMessagesCache: Map<string, HelpDeskMessage[]> = new Map();
  private readyPromise: Promise<void> | null = null;

  private async ensureReady(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      // Fast-path: Only await legacy migration if an old tickets .enc file actually exists on disk;
      // otherwise open desk.db directly without blocking on config.db!
      const legacyTicketsPath = `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/whitedesk_vault_tickets.enc`;
      const hasLegacyTickets = await ReactNativeBlobUtil.fs.exists(legacyTicketsPath).catch(() => false);
      if (hasLegacyTickets) {
        await ensureLegacyVaultsMigrated();
      } else {
        void ensureLegacyVaultsMigrated();
      }
      await deskVaultDb.ensureOpen();
    })();
    return this.readyPromise;
  }

  /**
   * Forces next read to refresh from SQLite `desk.db` (e.g., after native killed-state FCM sealing).
   */
  invalidateWarmCache(ticketId?: string): void {
    this.inMemoryTicketsCache = null;
    if (ticketId) {
      this.inMemoryMessagesCache.delete(String(ticketId).trim());
    } else {
      this.inMemoryMessagesCache.clear();
    }
  }

  /**
   * 0.00ms synchronous warm RAM snapshot for instant UI rendering.
   */
  getWarmTicketsSync(): HelpDeskTicket[] | null {
    return this.inMemoryTicketsCache ? [...this.inMemoryTicketsCache] : null;
  }

  /**
   * 0.00ms synchronous warm RAM snapshot of a ticket's messages.
   */
  getWarmMessagesSync(ticketId: string): HelpDeskMessage[] | null {
    const cleanId = String(ticketId).trim();
    const cached = this.inMemoryMessagesCache.get(cleanId);
    return cached ? [...cached] : null;
  }

  /**
   * Synchronous < 3ms Zero-Knowledge TEMP FTS5 search across ticket subjects & all message bodies.
   */
  searchTicketIdsFtsSync(query: string): Set<string> | null {
    return deskVaultDb.searchTicketIdsFtsSync(query);
  }

  /**
   * Cleans heavy base64 data from ticket headers so ticket rows stay compact.
   */
  private sanitizeTicketHeaders(tickets: HelpDeskTicket[]): HelpDeskTicket[] {
    return tickets.map((t) => {
      const cleanAttachments = t.attachments
        ? t.attachments.map((a) => ({
            ...a,
            data: '',
          }))
        : undefined;

      return {
        ...t,
        attachment_data: null,
        attachments: cleanAttachments,
      };
    });
  }

  /**
   * Reads all tickets from isolated WAL SQLite `vaults/desk/desk.db` (or warm RAM cache).
   */
  async getTickets(forceRefresh: boolean = false): Promise<HelpDeskTicket[]> {
    if (!forceRefresh && this.inMemoryTicketsCache) {
      return [...this.inMemoryTicketsCache];
    }

    try {
      await this.ensureReady();
      const loaded = await deskVaultDb.getAllTickets();
      const sanitized = this.sanitizeTicketHeaders(loaded);
      this.inMemoryTicketsCache = sanitized;
      return [...sanitized];
    } catch (err) {
      console.warn('[KeystoreTicketVault] Failed to read SQLite desk vault:', err);
      this.inMemoryTicketsCache = [];
      return [];
    }
  }

  /**
   * Persists ticket array into isolated WAL SQLite `vaults/desk/desk.db` + RAM TEMP FTS5.
   */
  async saveTickets(tickets: HelpDeskTicket[]): Promise<void> {
    const sanitized = this.sanitizeTicketHeaders(tickets);
    this.inMemoryTicketsCache = [...sanitized];

    try {
      await this.ensureReady();
      await deskVaultDb.saveTicketsBatch(sanitized);
    } catch (err) {
      console.warn('[KeystoreTicketVault] Error writing tickets to SQLite desk vault:', err);
    }
  }

  /**
   * Inserts or updates a single ticket row in `vaults/desk/desk.db`.
   */
  async upsertTicket(ticket: HelpDeskTicket): Promise<void> {
    await this.ensureReady();
    const list = await this.getTickets();
    const idx = list.findIndex((t) => t.id === ticket.id);
    const mergedTicket: HelpDeskTicket =
      idx >= 0
        ? {
            ...list[idx],
            ...ticket,
            updated_at: Math.max(list[idx].updated_at || 0, ticket.updated_at || Date.now()),
          }
        : ticket;

    const [sanitizedOne] = this.sanitizeTicketHeaders([mergedTicket]);
    await deskVaultDb.upsertTicket(sanitizedOne);

    if (idx >= 0) {
      list[idx] = sanitizedOne;
    } else {
      list.unshift(sanitizedOne);
    }
    list.sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
    this.inMemoryTicketsCache = [...list];
  }

  /**
   * Deletes a ticket, its messages, and marks packfile blocks/segments deleted (triggers >40% compaction).
   */
  async deleteTicket(ticketId: string): Promise<void> {
    const cleanId = String(ticketId).trim();
    await this.ensureReady();
    await deskVaultDb.deleteTicket(cleanId);

    this.inMemoryMessagesCache.delete(cleanId);
    if (this.inMemoryTicketsCache) {
      this.inMemoryTicketsCache = this.inMemoryTicketsCache.filter((t) => t.id !== cleanId);
    }
  }

  /**
   * Retrieves messages for a ticket from warm RAM cache or SQLite `desk.db`.
   */
  async getMessages(ticketId: string, forceRefresh: boolean = false): Promise<HelpDeskMessage[]> {
    const cleanId = String(ticketId).trim();
    if (!forceRefresh) {
      const warm = this.inMemoryMessagesCache.get(cleanId);
      if (warm) {
        return [...warm];
      }
    }

    try {
      await this.ensureReady();
      const loaded = await deskVaultDb.getMessagesForTicket(cleanId);
      this.inMemoryMessagesCache.set(cleanId, loaded);
      return [...loaded];
    } catch (err) {
      console.warn(`[KeystoreTicketVault] Failed to read messages for ${cleanId}:`, err);
      return [];
    }
  }

  /**
   * Paginated message windowing (`ORDER BY created_at ASC`, default last 40 messages).
   */
  async getMessagesWindow(
    ticketId: string,
    limit: number = 40,
    beforeCreatedAt?: number
  ): Promise<HelpDeskMessage[]> {
    const cleanId = String(ticketId).trim();
    await this.ensureReady();
    return deskVaultDb.getMessagesForTicket(cleanId, limit, beforeCreatedAt);
  }

  /**
   * Offloads binary attachments (> 512 B) to encrypted 64 MB append-only `desk_pack_XXX.bin`,
   * generates 240px `thumb_blob` for images, and seals messages into SQLite `desk.db` + TEMP FTS5.
   */
  async saveMessages(ticketId: string, messages: HelpDeskMessage[]): Promise<void> {
    const cleanId = String(ticketId).trim();
    await this.ensureReady();

    const sanitizedMessages: HelpDeskMessage[] = [];
    const thumbBlobsByMsgId = new Map<string, Uint8Array>();
    const newAttachments: AttachmentRowRecord[] = [];
    const newSegments: PackSegmentRef[] = [];

    for (const msg of messages) {
      const msgCopy: HelpDeskMessage = { ...msg };

      // 1. Single attachment offload (> 512 B non-JSON/non-diagnostic -> desk_pack_XXX.bin)
      const isSingleJsonOrDiag =
        msgCopy.attachment_type === 'diagnostic' ||
        msgCopy.attachment_type === 'multi' ||
        msgCopy.attachment_name?.includes('diagnostics.whitedesk') ||
        msgCopy.attachment_data?.trim().startsWith('{') ||
        msgCopy.attachment_data?.trim().startsWith('[');

      if (msgCopy.attachment_data && msgCopy.attachment_data.length > 512 && !isSingleJsonOrDiag) {
        if (!msgCopy.attachment_data.startsWith('file://')) {
          try {
            const cleanBase64 = msgCopy.attachment_data.replace(/^data:[^;]+;base64,/, '').trim();
            const rawBytes = base64ToBytes(cleanBase64);
            if (rawBytes.length > 512) {
              if (!thumbBlobsByMsgId.has(msgCopy.id) && isImageAttachment(msgCopy.attachment_name, msgCopy.attachment_type)) {
                const thumb = await packfileStore.generateThumb240Blob(cleanBase64);
                if (thumb) thumbBlobsByMsgId.set(msgCopy.id, thumb);
              }
              const packRes = await packfileStore.appendEncryptedAttachment(rawBytes, msgCopy.attachment_name);
              msgCopy.attachment_data = packRes.uri;
              newAttachments.push({
                id: packRes.attId,
                msg_id: msgCopy.id,
                ticket_id: cleanId,
                pack_id: packRes.packId,
                byte_offset: packRes.byteOffset,
                byte_length: packRes.byteLength,
                mime_type: guessMime(msgCopy.attachment_name, msgCopy.attachment_type),
                file_name: msgCopy.attachment_name || 'attachment.bin',
              });
              if (packRes.segments) newSegments.push(...packRes.segments);
            }
          } catch (e) {
            console.warn('[KeystoreTicketVault] Failed to offload single attachment to packfile:', e);
          }
        }
      }

      // 2. Multiple attachments offload (> 512 B non-JSON/non-diagnostic -> desk_pack_XXX.bin)
      if (msgCopy.attachments && msgCopy.attachments.length > 0) {
        const offloadedList = [];
        for (let idx = 0; idx < msgCopy.attachments.length; idx++) {
          const a = { ...msgCopy.attachments[idx] };
          const isItemJsonOrDiag =
            (a as any).type === 'diagnostic' ||
            a.name?.includes('diagnostics.whitedesk') ||
            a.data?.trim().startsWith('{') ||
            a.data?.trim().startsWith('[');

          if (a.data && a.data.length > 512 && !a.data.startsWith('file://') && !isItemJsonOrDiag) {
            try {
              const cleanBase64 = a.data.replace(/^data:[^;]+;base64,/, '').trim();
              const rawBytes = base64ToBytes(cleanBase64);
              if (rawBytes.length > 512) {
                const attMime = (a as any).mimeType as string | undefined;
                if (!thumbBlobsByMsgId.has(msgCopy.id) && isImageAttachment(a.name, a.type, attMime)) {
                  const thumb = await packfileStore.generateThumb240Blob(cleanBase64);
                  if (thumb) thumbBlobsByMsgId.set(msgCopy.id, thumb);
                }
                const packRes = await packfileStore.appendEncryptedAttachment(rawBytes, a.name);
                a.data = packRes.uri;
                newAttachments.push({
                  id: packRes.attId,
                  msg_id: msgCopy.id,
                  ticket_id: cleanId,
                  pack_id: packRes.packId,
                  byte_offset: packRes.byteOffset,
                  byte_length: packRes.byteLength,
                  mime_type: attMime || guessMime(a.name, a.type),
                  file_name: a.name || 'attachment.bin',
                });
                if (packRes.segments) newSegments.push(...packRes.segments);
              }
            } catch (e) {
              console.warn('[KeystoreTicketVault] Failed to offload multi-attachment item to packfile:', e);
            }
          }
          offloadedList.push(a);
        }
        msgCopy.attachments = offloadedList;
      }

      sanitizedMessages.push(msgCopy);
    }

    this.inMemoryMessagesCache.set(cleanId, [...sanitizedMessages]);

    try {
      await deskVaultDb.upsertMessages(
        cleanId,
        sanitizedMessages,
        thumbBlobsByMsgId,
        newAttachments,
        newSegments
      );
    } catch (err) {
      console.warn(`[KeystoreTicketVault] Failed to persist messages to desk.db for ${cleanId}:`, err);
    }
  }

  /**
   * Appends a single message to a ticket in SQLite `desk.db` + Packfile.
   */
  async appendMessage(ticketId: string, message: HelpDeskMessage): Promise<void> {
    const cleanId = String(ticketId).trim();
    const list = await this.getMessages(cleanId);
    if (!list.some((m) => m.id === message.id)) {
      list.push(message);
      list.sort((a, b) => a.created_at - b.created_at);
      await this.saveMessages(cleanId, [message]);
      // Keep full sorted warm cache in RAM
      const updated = await deskVaultDb.getMessagesForTicket(cleanId);
      this.inMemoryMessagesCache.set(cleanId, updated);
    }
  }
}

export const keystoreTicketVault = new KeystoreTicketVault();
