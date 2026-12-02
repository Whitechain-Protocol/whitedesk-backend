/**
 * WhiteDesk Sovereign Relay Client (Cloudflare D1 + R2 + Vaporization)
 * Zero Personal Data: All messages E2EE AES-256-GCM encrypted & transient in D1/R2 until Keystore ACK vaporization.
 */

import { WhiteDeskCrypto } from '../whitedesk-sdk';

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
    ticket_type?: 'ticket' | 'discussion';
    thread_id?: string | null;
    key_envelopes?: Array<{ admin_blind_id: string; encrypted_room_key: string }> | string | null;
    pending_admins?: string[] | string | null;
    expires_at?: number;
  }): Promise<{ success: boolean; id?: string; error?: string }> {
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
          encrypted_payload: sealedPayload,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        return { success: true, id: json.id };
      }
      const errText = await res.text();
      return { success: false, error: errText };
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
  async confirmRelayAck(id: string, r2_key?: string | null, admin_blind_id?: string | null): Promise<boolean> {
    try {
      const res = await fetch(`${RELAY_BASE_URL.replace(/\/$/, '')}/api/relay/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, r2_key, admin_blind_id }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  /**
   * Uploads base64 encoded attachment to Cloudflare R2 bucket.
   * When pairIds are provided, encrypts attachment client-side with AES-256-GCM before upload (.enc).
   */
  async uploadRelayAttachmentBase64(
    base64Data: string,
    contentType: string = 'application/octet-stream',
    pairIds?: RelayPairIds
  ): Promise<{ success: boolean; r2_key?: string; error?: string }> {
    try {
      const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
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
        return { success: true, r2_key: json.r2_key };
      }
      return { success: false, error: await res.text() };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Downloads attachment from Cloudflare R2 bucket as base64 string.
   * Automatically decrypts E2EE_GCM_V1 encrypted R2 blobs when pairIds are provided.
   */
  async fetchRelayAttachment(r2Key: string, pairIds?: RelayPairIds): Promise<string | null> {
    try {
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
        // Check if R2 payload is an E2EE_GCM_V1 encrypted blob (starts with base64("E2EE_GCM_V1:") = "RTJFRV9HQ01fVjE6")
        if (rawB64.startsWith('RTJFRV9HQ01fVjE6')) {
          if (!pairIds?.senderBlindId || !pairIds?.recipientBlindId) {
            console.warn('[relayClient] Encrypted R2 attachment requires pairIds to decrypt:', r2Key);
            return null;
          }
          try {
            const sealedAscii = base64ToAscii(rawB64);
            return WhiteDeskCrypto.decryptForPair(
              sealedAscii,
              pairIds.senderBlindId,
              pairIds.recipientBlindId
            );
          } catch (decErr) {
            console.warn('[relayClient] R2 attachment AES-256-GCM decrypt failed:', r2Key, decErr);
            return null;
          }
        }
        return rawB64;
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
