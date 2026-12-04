/**
 * WhiteDesk Sovereign Relay Client (Cloudflare D1 + R2 + Vaporization)
 * Zero Personal Data: All messages E2EE AES-256-GCM encrypted & transient in D1/R2 until Keystore ACK vaporization.
 */

import { WhiteDeskCrypto } from '../whitedesk-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/ciphers/utils.js';
import { base64ToBytes, bytesToBase64 } from './vaultEngine/vaultKeys';

export const R2_CHUNK_MAX_BYTES = 25_165_824; // 24 MB exact
const CHUNK_RETRY_DELAYS_MS = [0, 1200, 3000];

const RELAY_BASE_URL =
  process.env.EXPO_PUBLIC_DO_RELAY_URL || 'https://api.whitedesk.one';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function asciiToBase64(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i += 3) {
    const a = str.charCodeAt(i);
    const b = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
    const c = i + 2 < str.length ? str.charCodeAt(i + 2) : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < str.length ? BASE64_CHARS[(triple >> 6) & 63] : '=';
    out += i + 2 < str.length ? BASE64_CHARS[triple & 63] : '=';
  }
  return out;
}

function base64ToAscii(b64: string): string {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  let out = '';
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = BASE64_CHARS.indexOf(clean[i]);
    const c2 = BASE64_CHARS.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === '=' ? -1 : BASE64_CHARS.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === '=' ? -1 : BASE64_CHARS.indexOf(clean[i + 3]);
    if (c1 < 0 || c2 < 0) break;
    out += String.fromCharCode((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) out += String.fromCharCode(((c3 & 3) << 6) | c4);
  }
  return out;
}

export interface RelayPairIds {
  senderBlindId: string;
  recipientBlindId: string;
}

export interface RelayInboxMessage {
  id: string;
  ticket_id: string;
  recipient_blind_id: string;
  sender_blind_id: string;
  encrypted_payload: string;
  attachment_r2_key?: string | null;
  created_at: number;
  expires_at: number;
  _decryptFailed?: boolean;
}

export const relayClient = {
  /**
   * Sovereign Relay (Cloudflare D1 + R2 + Vaporization)
   * Automatically encrypts payload with AES-256-GCM (User Blind ID + Admin Blind ID pair key).
   */
  async sendRelayMessage(payload: {
    ticket_id: string;
    recipient_blind_id: string;
    sender_blind_id: string;
    encrypted_payload: string;
    attachment_r2_key?: string | null;
    attachment_r2_chunks?: string[] | null;
    attachment_count?: number;
    attachment_total_bytes?: number;
    tenant_blind_id?: string | null;
    client_platform?: 'desktop' | 'mobile' | 'web' | 'worker';
    actor_role?: string;
    ticket_type?: 'ticket' | 'discussion';
    thread_id?: string | null;
    key_envelopes?: Array<{ admin_blind_id: string; encrypted_room_key: string }> | string | null;
    pending_admins?: string[] | string | null;
    expires_at?: number;
  }): Promise<{ success: boolean; id?: string; error?: string; status?: number }> {
    try {
      const sealedPayload =
        payload.encrypted_payload && payload.sender_blind_id && payload.recipient_blind_id
          ? WhiteDeskCrypto.encryptForPair(
              payload.encrypted_payload,
              payload.sender_blind_id,
              payload.recipient_blind_id
            )
          : payload.encrypted_payload;

      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/relay/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          client_platform: payload.client_platform || 'mobile',
          encrypted_payload: sealedPayload,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        return { success: true, id: json.id, status: res.status };
      }
      const errText = await res.text();
      return { success: false, error: errText, status: res.status };
    } catch (e: any) {
      console.warn('[relayClient] sendRelayMessage network error:', e);
      return { success: false, error: e.message };
    }
  },

  /**
   * Fetches transient encrypted items from Cloudflare D1 relay table and decrypts AES-256-GCM locally.
   */
  async fetchRelayInbox(params: {
    recipient_blind_id?: string;
    ticket_id?: string;
    is_founder?: boolean;
  }): Promise<RelayInboxMessage[]> {
    try {
      const q = new URLSearchParams();
      if (params.recipient_blind_id) q.set('recipient_blind_id', params.recipient_blind_id);
      if (params.ticket_id) q.set('ticket_id', params.ticket_id);
      if (params.is_founder) q.set('is_founder', 'true');

      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/relay/inbox?${q.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const json = await res.json();
        const rawMessages: RelayInboxMessage[] = json.messages || [];
        return rawMessages.map((msg) => {
          if (msg.encrypted_payload && msg.encrypted_payload.startsWith('E2EE_GCM_V1:')) {
            try {
              const plain = WhiteDeskCrypto.decryptForPair(
                msg.encrypted_payload,
                msg.sender_blind_id,
                msg.recipient_blind_id
              );
              return { ...msg, encrypted_payload: plain, _decryptFailed: false };
            } catch (decErr) {
              console.warn('[relayClient] AES-256-GCM decrypt failed for msg:', msg.id, decErr);
              return { ...msg, _decryptFailed: true };
            }
          }
          return msg;
        });
      }
      return [];
    } catch (e) {
      console.warn('[relayClient] fetchRelayInbox network error:', e);
      return [];
    }
  },

  /**
   * ACK Vaporization: Immediately deletes message from D1 and attachment from R2 (if no other refs remain).
   */
  async confirmRelayAck(
    id: string,
    r2_key?: string | null,
    admin_blind_id?: string | null,
    r2_keys?: string[] | null
  ): Promise<boolean> {
    try {
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/relay/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, r2_key, r2_keys, admin_blind_id }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  /**
   * 24 MB Multi-Part Chunked Binary R2 Upload:
   * Slices payload via Uint8Array.subarray(), encrypts each chunk client-side with AES-256-GCM,
   * uploads raw binary (application/octet-stream) to /api/relay/upload-chunk with 3 retries (0ms, 1.2s, 3s),
   * enforces tenant limits on Worker, and cleans up partial chunks on failure.
   */
  async uploadRelayAttachmentChunked(params: {
    rawBytes: Uint8Array;
    ticketId: string;
    msgId: string;
    attId: string;
    tenantBlindId: string;
    attachmentCount: number;
    totalBytes: number;
    pairIds?: RelayPairIds;
    actorRole?: string;
    clientPlatform?: 'desktop' | 'mobile' | 'web';
  }): Promise<{
    success: boolean;
    chunks: string[];
    total_size: number;
    sha256: string;
    error?: string;
    limitExceeded?: boolean;
  }> {
    const baseUrl = RELAY_BASE_URL.replace(/\/$/, '');
    const rawBytes = params.rawBytes;
    const digestHex = bytesToHex(sha256(rawBytes));
    const uploadedKeys: string[] = [];

    // Resolve pair IDs & headers ONCE before the chunk loop
    const senderBlind = params.pairIds?.senderBlindId || '';
    const recipientBlind = params.pairIds?.recipientBlindId || '';
    const safeTicket = (params.ticketId || 'tkt').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeMsg = (params.msgId || 'msg').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeAtt = (params.attId || 'att').replace(/[^a-zA-Z0-9._-]/g, '_');
    const totalChunks = Math.max(1, Math.ceil(rawBytes.length / R2_CHUNK_MAX_BYTES));

    const cleanupPartial = async () => {
      if (uploadedKeys.length === 0) return;
      try {
        await fetch(`${baseUrl}/api/relay/cleanup-chunks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ r2_keys: uploadedKeys }),
        });
      } catch {}
    };

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * R2_CHUNK_MAX_BYTES;
      const end = Math.min(start + R2_CHUNK_MAX_BYTES, rawBytes.length);
      const plainSlice = rawBytes.subarray(start, end);
      const chunkKey = `tickets/${safeTicket}/${safeMsg}/${safeAtt}_p${String(idx).padStart(3, '0')}.enc`;

      let wireBytes: Uint8Array = plainSlice;
      if (senderBlind && recipientBlind) {
        const sealedStr = WhiteDeskCrypto.encryptForPair(
          bytesToBase64(plainSlice),
          senderBlind,
          recipientBlind
        );
        const encBytes = new Uint8Array(sealedStr.length);
        for (let i = 0; i < sealedStr.length; i++) encBytes[i] = sealedStr.charCodeAt(i);
        wireBytes = encBytes;
      }

      let chunkOk = false;
      let lastErr = 'Chunk upload failed';
      let limitHit = false;

      for (let attempt = 0; attempt < CHUNK_RETRY_DELAYS_MS.length; attempt++) {
        const delayMs = CHUNK_RETRY_DELAYS_MS[attempt];
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        try {
          const res = await fetch(`${baseUrl}/api/relay/upload-chunk`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Chunk-Key': chunkKey,
              'X-Tenant-Blind-Id': params.tenantBlindId || '',
              'X-Total-Bytes': String(params.totalBytes || rawBytes.length),
              'X-Attachment-Count': String(params.attachmentCount || 1),
              'X-Actor-Blind-Id': senderBlind,
              'X-Actor-Role': params.actorRole || '',
              'X-Client-Platform': params.clientPlatform || 'mobile',
            },
            body: wireBytes as any,
          });
          if (res.ok) {
            const json = await res.json();
            uploadedKeys.push(json.r2_key || chunkKey);
            chunkOk = true;
            break;
          }
          const errText = await res.text();
          lastErr = errText;
          if (res.status === 413 || errText.includes('ERR_WORKER_ATTACHMENT_LIMIT_EXCEEDED')) {
            limitHit = true;
            break;
          }
        } catch (netErr: any) {
          lastErr = netErr?.message || 'Network error';
        }
      }

      if (!chunkOk) {
        await cleanupPartial();
        return {
          success: false,
          chunks: [],
          total_size: rawBytes.length,
          sha256: digestHex,
          error: lastErr,
          limitExceeded: limitHit,
        };
      }
    }

    return {
      success: true,
      chunks: uploadedKeys,
      total_size: rawBytes.length,
      sha256: digestHex,
    };
  },

  /**
   * Downloads and reassembles multi-part R2 chunks in order, decrypts each chunk,
   * and verifies raw SHA-256 digest before returning bytes (Burn-on-ACK should only fire if non-null).
   */
  async fetchRelayAttachmentChunks(
    chunks: string[],
    expectedSha256?: string | null,
    pairIds?: RelayPairIds
  ): Promise<Uint8Array | null> {
    if (!Array.isArray(chunks) || chunks.length === 0) return null;
    const baseUrl = RELAY_BASE_URL.replace(/\/$/, '');
    const senderBlind = pairIds?.senderBlindId || '';
    const recipientBlind = pairIds?.recipientBlindId || '';
    const plainParts: Uint8Array[] = [];
    let totalLen = 0;

    for (const chunkKey of chunks) {
      try {
        const res = await fetch(
          `${baseUrl}/api/relay/attachment/${encodeURIComponent(chunkKey)}`,
          { method: 'GET' }
        );
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let plainSlice: Uint8Array = bytes;
        if (senderBlind && recipientBlind) {
          let ascii = '';
          const step = 0x8000;
          for (let i = 0; i < bytes.length; i += step) {
            ascii += String.fromCharCode.apply(null, bytes.subarray(i, i + step) as any);
          }
          if (ascii.startsWith('E2EE_GCM_V1:')) {
            const decB64 = WhiteDeskCrypto.decryptForPair(ascii, senderBlind, recipientBlind);
            plainSlice = base64ToBytes(decB64);
          }
        }
        plainParts.push(plainSlice);
        totalLen += plainSlice.length;
      } catch (e) {
        console.warn('[relayClient] fetchRelayAttachmentChunks error:', chunkKey, e);
        return null;
      }
    }

    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of plainParts) {
      merged.set(part, offset);
      offset += part.length;
    }

    if (expectedSha256) {
      const actualHex = bytesToHex(sha256(merged));
      if (actualHex.toLowerCase() !== expectedSha256.toLowerCase()) {
        console.warn('[relayClient] SHA-256 mismatch on chunked attachment — aborting ACK.');
        return null;
      }
    }
    return merged;
  },

  /**
   * Reports a sanitized Zero-Knowledge system event to D1 `whitedesk_system_logs` (fire-and-forget).
   * Recursively strips forbidden PII / secret keys before transmission.
   */
  async reportSystemLog(entry: {
    module: string;
    event_code: string;
    severity?: 'info' | 'warn' | 'error';
    platform?: 'desktop' | 'mobile' | 'web' | 'worker';
    actor_blind_id?: string | null;
    actor_role?: string | null;
    description?: string;
    meta?: Record<string, any>;
  }): Promise<void> {
    const FORBIDDEN = new Set([
      'filename',
      'file_name',
      'subject',
      'body',
      'message',
      'mnemonic',
      'privatekey',
      'private_key',
      'secret',
      'token',
    ]);
    const sanitize = (val: any, depth: number = 0): any => {
      if (depth > 6 || val === null || val === undefined) return val;
      if (Array.isArray(val)) return val.map((v) => sanitize(v, depth + 1));
      if (typeof val === 'object') {
        const out: Record<string, any> = {};
        for (const [k, v] of Object.entries(val)) {
          if (FORBIDDEN.has(k.toLowerCase())) continue;
          out[k] = sanitize(v, depth + 1);
        }
        return out;
      }
      return val;
    };
    try {
      await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/audit/log`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...entry,
          meta: entry.meta ? sanitize(entry.meta) : undefined,
          platform: entry.platform || 'mobile',
        }),
      });
    } catch {}
  },

  /**
   * Uploads base64 encoded attachment to Cloudflare R2 bucket.
   * When pairIds are provided, encrypts attachment client-side with AES-256-GCM before upload (.enc).
   */
  async uploadRelayAttachmentBase64(
    base64Data: string,
    contentType: string = 'application/octet-stream',
    pairIds?: RelayPairIds,
    chunkMeta?: {
      ticketId?: string;
      msgId?: string;
      attId?: string;
      tenantBlindId?: string;
      attachmentCount?: number;
      actorRole?: string;
    }
  ): Promise<{ success: boolean; r2_key?: string; chunks?: string[]; sha256?: string; total_size?: number; error?: string }> {
    try {
      const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
      const isJsonMulti = cleanBase64.trimStart().startsWith('[') || cleanBase64.trimStart().startsWith('{');
      const estimatedBytes = isJsonMulti
        ? cleanBase64.length
        : Math.floor((cleanBase64.length * 3) / 4);

      // Automatically switch to 24 MB Multi-Part Binary Chunked R2 Engine when payload exceeds 24 MB
      if (estimatedBytes > R2_CHUNK_MAX_BYTES) {
        const rawBytes = isJsonMulti
          ? new TextEncoder().encode(cleanBase64)
          : base64ToBytes(cleanBase64);
        const chunkedRes = await relayClient.uploadRelayAttachmentChunked({
          rawBytes,
          ticketId: chunkMeta?.ticketId || 'tkt',
          msgId: chunkMeta?.msgId || `msg_${Date.now().toString(36)}`,
          attId: chunkMeta?.attId || `att_${Date.now().toString(36)}`,
          tenantBlindId: chunkMeta?.tenantBlindId || '',
          attachmentCount: chunkMeta?.attachmentCount || 1,
          totalBytes: rawBytes.length,
          pairIds,
          actorRole: chunkMeta?.actorRole,
          clientPlatform: 'mobile',
        });
        if (!chunkedRes.success) {
          return { success: false, error: chunkedRes.error };
        }
        const manifestKey = JSON.stringify({
          chunks: chunkedRes.chunks,
          total_size: chunkedRes.total_size,
          sha256: chunkedRes.sha256,
          is_json_text: isJsonMulti,
        });
        return {
          success: true,
          r2_key: manifestKey,
          chunks: chunkedRes.chunks,
          sha256: chunkedRes.sha256,
          total_size: chunkedRes.total_size,
        };
      }

      let payloadBase64 = cleanBase64;
      let effectiveContentType = contentType;
      if (pairIds?.senderBlindId && pairIds?.recipientBlindId) {
        const sealed = WhiteDeskCrypto.encryptForPair(
          cleanBase64,
          pairIds.senderBlindId,
          pairIds.recipientBlindId
        );
        payloadBase64 = asciiToBase64(sealed);
        effectiveContentType = 'application/octet-stream';
      }
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/relay/upload-attachment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64: payloadBase64, content_type: effectiveContentType }),
      });
      if (res.ok) {
        const json = await res.json();
        return { success: true, r2_key: json.r2_key, total_size: estimatedBytes };
      }
      return { success: false, error: await res.text() };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Decrypts a raw base64 R2 blob that was already downloaded by Native background spool.
   */
  decryptSpooledR2Base64(rawB64: string, pairIds?: RelayPairIds): string | null {
    if (!rawB64) return null;
    if (rawB64.startsWith('RTJFRV9HQ01fVjE6')) {
      if (!pairIds?.senderBlindId || !pairIds?.recipientBlindId) return null;
      try {
        const sealedAscii = base64ToAscii(rawB64);
        return WhiteDeskCrypto.decryptForPair(
          sealedAscii,
          pairIds.senderBlindId,
          pairIds.recipientBlindId
        );
      } catch (decErr) {
        console.warn('[relayClient] Spooled R2 AES-256-GCM decrypt failed:', decErr);
        return null;
      }
    }
    return rawB64;
  },

  /**
   * Downloads attachment from Cloudflare R2 bucket as base64 string.
   * Automatically decrypts E2EE_GCM_V1 encrypted R2 blobs when pairIds are provided.
   */
  async fetchRelayAttachment(r2Key: string, pairIds?: RelayPairIds): Promise<string | null> {
    try {
      const trimmedKey = (r2Key || '').trim();
      if (trimmedKey.startsWith('[') || trimmedKey.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmedKey);
          const chunks: string[] = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.chunks)
            ? parsed.chunks
            : [];
          if (chunks.length > 0) {
            const expectedSha = !Array.isArray(parsed) ? parsed?.sha256 : null;
            const isJsonText = !Array.isArray(parsed) && Boolean(parsed?.is_json_text);
            const verifiedBytes = await relayClient.fetchRelayAttachmentChunks(chunks, expectedSha, pairIds);
            if (!verifiedBytes) return null;
            return isJsonText ? new TextDecoder().decode(verifiedBytes) : bytesToBase64(verifiedBytes);
          }
        } catch {}
      }

      const res = await fetch(
        `${RELAY_BASE_URL.replace(/\/$/, '')}/api/relay/attachment/${encodeURIComponent(r2Key)}?format=base64`,
        {
          headers: { Accept: 'application/json' },
        }
      );
      if (res.ok) {
        const json = await res.json();
        const rawB64: string | null = json.base64 || null;
        if (!rawB64) return null;
        return relayClient.decryptSpooledR2Base64(rawB64, pairIds);
      }
      return null;
    } catch (e: any) {
      console.warn('[relayClient] fetchRelayAttachment error:', e);
      return null;
    }
  },

  /**
   * Sends admin active heartbeat to Cloudflare D1 roster.
   */
  async sendRosterHeartbeat(params: {
    blind_id: string;
    enterprise_blind_id: string;
    org_id?: string;
    app_id?: string;
    name?: string;
    categories?: string[] | string;
    open_tickets?: number;
    is_active?: number;
    snooze_until?: number;
  }): Promise<{ success: boolean; is_active?: number; counter?: number; snooze_until?: number; error?: string }> {
    try {
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/roster/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      if (res.ok) return await res.json();
      return { success: false, error: await res.text() };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Requests optimal admin allocation for a new ticket via fair load-balancing.
   */
  async allocateTicketAdmin(params: {
    enterprise_blind_id: string;
    org_id?: string;
    app_id?: string;
    category?: string;
  }): Promise<{ success: boolean; assigned_admin_blind_id: string; name?: string | null; counter?: number; open_tickets?: number; sla_minutes?: number; error?: string }> {
    try {
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/tickets/allocate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      if (res.ok) return await res.json();
      return { success: false, assigned_admin_blind_id: 'unassigned', error: await res.text() };
    } catch (e: any) {
      return { success: false, assigned_admin_blind_id: 'unassigned', error: e.message };
    }
  },

  /**
   * Claims next waiting ticket from enterprise pool (Fair Queue / Round-Robin)
   */
  async claimNextPoolTicket(params: {
    enterprise_blind_id: string;
    admin_blind_id: string;
    admin_name?: string;
  }): Promise<{ success: boolean; claimed: boolean; ticket_id?: string; item?: any }> {
    try {
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/tickets/claim-next-pool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      if (res.ok) return await res.json();
      return { success: false, claimed: false };
    } catch (e) {
      console.warn('[relayClient] claimNextPoolTicket error:', e);
      return { success: false, claimed: false };
    }
  },

  /**
   * Dispatches twin tickets (new assigned admin ticket + revoked read-only ticket) to D1 transient pool.
   */
  async reissueTwinTickets(params: {
    twin_a: Partial<RelayInboxMessage>;
    twin_b: Partial<RelayInboxMessage>;
    old_admin_blind_id?: string;
    new_admin_blind_id?: string;
    enterprise_blind_id?: string;
  }): Promise<{ success: boolean; twin_a_id?: string; twin_b_id?: string; error?: string }> {
    try {
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/tickets/reissue-twin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      if (res.ok) return await res.json();
      return { success: false, error: await res.text() };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Fetches full admin roster for an enterprise with real-time online/break statuses.
   */
  async fetchAdminRoster(enterpriseBlindId: string): Promise<any[]> {
    try {
      const res = await fetch(
        `${RELAY_BASE_URL.replace(/\/$/, '')}/api/roster/list?enterprise_blind_id=${encodeURIComponent(enterpriseBlindId)}`,
        { headers: { Accept: 'application/json' } }
      );
      if (res.ok) {
        const json = await res.json();
        return json.roster || [];
      }
      return [];
    } catch (e) {
      console.warn('[relayClient] fetchAdminRoster error:', e);
      return [];
    }
  },
};

export default relayClient;
