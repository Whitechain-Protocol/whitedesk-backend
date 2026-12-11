/**
 * WhiteDesk Sovereign Relay Client (Cloudflare D1 + R2 + WD1 E2EE + Vaporization)
 * Zero Personal Data:
 * - Every HTTP request is signed with P-256 ECDSA (`whitedesk-auth-v1`).
 * - Every relay message is sealed in `WD1:` (single recipient) or `WD1M:` (multi-recipient pool/discussion)
 *   with an ephemeral P-256 ECDH (32B X) + HKDF-SHA256 + AES-256-GCM + inner P-256 sender signature.
 * - Attachments are encrypted with a random 32-byte per-file key (`WDA1`) transported inside the signed WD1 envelope.
 */

import {
  WhiteDeskCrypto,
  isValidP256PublicKey,
  computeBlindIdFromPublicKey,
  isWd1TextEnvelope,
  sealSignedRelayMessage,
  sealSignedRelayMessageMulti,
  openAndVerifySignedRelayMessage,
  generateAttachmentKeyHex,
  encryptAttachmentBytesWithFileKey,
  decryptAttachmentBytesWithFileKey,
  encryptAttachmentBytesFastAsync,
  decryptAttachmentBytesFastAsync,
  verifyAdminRosterTrustChain,
  Wd1RecipientTarget,
  SignedAdminRecord,
} from '../whitedesk-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes, bytesToUtf8 } from '@noble/ciphers/utils.js';
import { base64ToBytes, bytesToBase64 } from './vaultEngine/vaultKeys';
import { CryptoService } from './cryptoService';
import { signedApiFetch, WHITEDESK_BACKEND_URL } from './helpdesk/db';

export const R2_CHUNK_MAX_BYTES = 25_165_824; // 24 MB exact
const CHUNK_RETRY_DELAYS_MS = [0, 1200, 3000];

const RELAY_BASE_URL = (
  process.env.EXPO_PUBLIC_DO_RELAY_URL || WHITEDESK_BACKEND_URL || 'https://api.whitedesk.one'
).replace(/\/$/, '');

export interface RelayPairIds {
  senderBlindId: string;
  recipientBlindId: string;
  fileKeyHex?: string;
}

export interface RelayInboxMessage {
  id: string;
  ticket_id: string;
  ticket_type?: string;
  enterprise_blind_id?: string | null;
  is_unassigned?: number | boolean;
  needs_reencrypt_for?: string | null;
  recipient_blind_id: string;
  sender_blind_id: string;
  sender_pub_key?: string | null;
  encrypted_payload: string;
  attachment_r2_key?: string | null;
  created_at: number;
  expires_at: number;
  _decryptFailed?: boolean;
  _verifiedSenderPubKey?: string;
  _attachmentKeys?: Record<string, string>;
  _roomKeyHex?: string;
  /** An own message that nobody fetched in time; the server wrote this row in its place */
  _undelivered?: boolean;
}

const UNDELIVERED_MARK = 'WDN1:UNDELIVERED';

function r2KeysOf(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed?.chunks;
    if (Array.isArray(list)) return list.map(String);
  } catch {}
  return [raw];
}

/**
 * The file of a message and its key. The sender signs the storage name together with the key; older servers list a
 * file in several parts in another form, and only the signed one knows its checksum.
 */
export function resolveSignedAttachment(
  item: { attachment_r2_key?: string | null; _attachmentKeys?: Record<string, string> },
  inner?: string | null
): { r2Key: string | null; fileKeyHex?: string } {
  const r2Key = item.attachment_r2_key || inner || null;
  const keys = item._attachmentKeys || {};
  if (!r2Key || keys[r2Key]) return { r2Key, fileKeyHex: r2Key ? keys[r2Key] : undefined };
  const first = r2KeysOf(r2Key)[0];
  const signed = Object.keys(keys).find((k) => r2KeysOf(k)[0] === first);
  return signed ? { r2Key: signed, fileKeyHex: keys[signed] } : { r2Key };
}

// In-memory session cache of verified blind_id -> P-256 public key
const _verifiedPubKeyCache = new Map<string, { pubKeyHex: string; ts: number }>();
const _processedMsgIds = new Set<string>();

export async function resolveVerifiedRecipientPublicKey(
  recipientBlindId: string,
  enterpriseBlindId?: string | null
): Promise<string | null> {
  const clean = (recipientBlindId || '').trim().toLowerCase();
  if (!clean || !clean.startsWith('blind_')) return null;

  const cached = _verifiedPubKeyCache.get(clean);
  if (cached && Date.now() - cached.ts < 5 * 60_000) {
    return cached.pubKeyHex;
  }

  // First try signed key lookup endpoint
  const res = await signedApiFetch<{
    success: boolean;
    public_key?: string;
    admin_cert?: any;
  }>(`/api/keys/lookup?blind_id=${encodeURIComponent(clean)}`, { method: 'GET' });

  if (res.ok && res.data?.public_key && isValidP256PublicKey(res.data.public_key)) {
    const pub = res.data.public_key.toLowerCase();
    if (computeBlindIdFromPublicKey(pub) === clean) {
      _verifiedPubKeyCache.set(clean, { pubKeyHex: pub, ts: Date.now() });
      return pub;
    }
  }

  // Fallback: refresh enterprise roster and check verified trust chain
  if (enterpriseBlindId) {
    const targets = await resolveEnterpriseAdminTargets(enterpriseBlindId);
    const match = targets.find((t) => t.blindId === clean);
    if (match) return match.publicKeyHex;
  }
  return null;
}

export async function resolveEnterpriseAdminTargets(
  enterpriseBlindId: string
): Promise<Wd1RecipientTarget[]> {
  const cleanEnt = (enterpriseBlindId || '').trim();
  if (!cleanEnt) return [];

  const res = await signedApiFetch<{ success: boolean; roster?: any[] }>(
    `/api/roster/list?enterprise_blind_id=${encodeURIComponent(cleanEnt)}`,
    { method: 'GET' }
  );
  if (!res.ok || !Array.isArray(res.data?.roster)) return [];

  const rows = res.data!.roster!;
  const selfGenesisPub = rows.find((r) => r.enterprise_org_pub)?.enterprise_org_pub || null;

  const signedRecords: SignedAdminRecord[] = rows
    .filter((r) => r && r.is_active && r.pub_key && isValidP256PublicKey(r.pub_key))
    .map((r) => ({
      blind_id: String(r.blind_id || '').toLowerCase(),
      enterprise_blind_id: String(r.enterprise_blind_id || cleanEnt),
      role: String(r.role || 'admin'),
      pub_key: String(r.pub_key).toLowerCase(),
      signed_by_blind_id: r.signed_by_blind_id || null,
      signed_by_pub_key: r.signed_by_pub_key || null,
      authority_sig: r.authority_sig || null,
      signed_at: r.signed_at ? Number(r.signed_at) : null,
    }));

  // Section 7.5 trust chain (the roster also carries TheWhite founders, only as certificate signers).
  const verifiedMap = verifyAdminRosterTrustChain(signedRecords, {
    enterpriseSelfGenesisPubKeyHex: selfGenesisPub,
  });

  const out: Wd1RecipientTarget[] = [];
  const seen = new Set<string>();
  // Only admins of this enterprise receive a copy. Admins who joined with a code have no certificate yet:
  // they are included too, always bound by `computeBlindIdFromPublicKey(pub_key) === blind_id` below.
  const sourceList = signedRecords
    .filter((rec) => rec.enterprise_blind_id === cleanEnt)
    .sort((a, b) => Number(verifiedMap.has(b.blind_id)) - Number(verifiedMap.has(a.blind_id)));

  for (const rec of sourceList) {
    if (!isValidP256PublicKey(rec.pub_key)) continue;
    const derived = computeBlindIdFromPublicKey(rec.pub_key);
    if (derived !== rec.blind_id) continue;
    if (seen.has(derived)) continue;
    seen.add(derived);
    _verifiedPubKeyCache.set(derived, { pubKeyHex: rec.pub_key, ts: Date.now() });
    out.push({ blindId: derived, publicKeyHex: rec.pub_key });
  }
  return out;
}

export const relayClient = {
  /**
   * Sovereign Relay Send (Signed P-256 Auth + Strict WD1 / WD1M E2EE Envelope).
   * Plaintext is NEVER transmitted: if no valid recipient public key can be resolved, fails closed!
   */
  async sendRelayMessage(payload: {
    id?: string;
    ticket_id: string;
    recipient_blind_id: string;
    recipient_pub_key?: string | null;
    recipient_targets?: Wd1RecipientTarget[];
    sender_blind_id: string;
    encrypted_payload: string;
    attachment_r2_key?: string | null;
    attachment_r2_chunks?: string[] | null;
    attachment_keys?: Record<string, string>;
    attachment_count?: number;
    attachment_total_bytes?: number;
    enterprise_blind_id?: string | null;
    unit_id?: string | null;
    app_id?: string | null;
    category?: string | null;
    is_unassigned?: boolean;
    replaces_message_id?: string | null;
    client_platform?: 'desktop' | 'mobile' | 'web' | 'worker';
    actor_role?: string;
    ticket_type?: 'ticket' | 'discussion';
    thread_id?: string | null;
    /** For the response time: the server cannot read what this message is */
    sla_event?: 'answered' | 'taken_over';
    key_envelopes?: Array<{ admin_blind_id: string; encrypted_room_key: string }> | string | null;
    pending_admins?: string[] | string | null;
    expires_at?: number;
  }): Promise<{ success: boolean; id?: string; error?: string; status?: number }> {
    try {
      const ownIdentity = await CryptoService.ensureDeviceIdentity();
      const msgId = payload.id || `msg_${bytesToHex(sha256(utf8ToBytes(`${payload.ticket_id}:${Date.now()}:${Math.random()}`))).slice(0, 16)}`;
      const entId = payload.enterprise_blind_id || null;

      let sealedPayload = payload.encrypted_payload;
      if (!isWd1TextEnvelope(sealedPayload)) {
        const cleanRec = (payload.recipient_blind_id || '').trim().toLowerCase();

        // Multi-recipient path: pool ticket, discussion, or enterprise-addressed message
        if (
          payload.is_unassigned ||
          payload.ticket_type === 'discussion' ||
          (payload.recipient_targets && payload.recipient_targets.length > 0) ||
          cleanRec.startsWith('ent_') ||
          cleanRec === 'default' ||
          cleanRec === 'unassigned'
        ) {
          let targets = payload.recipient_targets || [];
          if (targets.length === 0 && entId) {
            targets = await resolveEnterpriseAdminTargets(entId);
          }
          if (targets.length === 0 && cleanRec.startsWith('ent_')) {
            targets = await resolveEnterpriseAdminTargets(cleanRec);
          }
          if (targets.length === 0) {
            return {
              success: false,
              error: 'ERR_WD1M_NO_VERIFIED_RECIPIENTS',
            };
          }
          sealedPayload = sealSignedRelayMessageMulti({
            ticketId: payload.ticket_id,
            msgId,
            senderPrivateKeyHex: ownIdentity.privateKeyHex,
            senderPublicKeyHex: ownIdentity.publicKeyHex,
            logicalRecipientId: cleanRec || entId || 'default',
            recipients: targets,
            body: payload.encrypted_payload,
            attachmentKeys: payload.attachment_keys,
          });
        } else {
          // Single-recipient direct WD1 envelope
          let recPub = payload.recipient_pub_key || null;
          if (!recPub) {
            recPub = await resolveVerifiedRecipientPublicKey(cleanRec, entId);
          }
          if (!recPub || !isValidP256PublicKey(recPub)) {
            return {
              success: false,
              error: 'ERR_WD1_RECIPIENT_PUBKEY_UNAVAILABLE',
            };
          }
          sealedPayload = sealSignedRelayMessage({
            ticketId: payload.ticket_id,
            msgId,
            senderPrivateKeyHex: ownIdentity.privateKeyHex,
            senderPublicKeyHex: ownIdentity.publicKeyHex,
            recipientBlindId: cleanRec,
            recipientPublicKeyHex: recPub,
            body: payload.encrypted_payload,
            attachmentKeys: payload.attachment_keys,
          });
        }
      }

      const res = await signedApiFetch<{ success: boolean; id?: string; error?: string }>(
        '/api/relay/send',
        {
          method: 'POST',
          baseUrl: RELAY_BASE_URL,
          body: {
            ...payload,
            id: msgId,
            sender_blind_id: ownIdentity.blindId,
            enterprise_blind_id: entId || undefined,
            client_platform: payload.client_platform || 'mobile',
            encrypted_payload: sealedPayload,
          },
        }
      );

      if (res.ok && res.data?.success) {
        return { success: true, id: res.data.id || msgId, status: res.status };
      }
      return { success: false, error: res.error || 'Relay send failed', status: res.status };
    } catch (e: any) {
      console.warn('[relayClient] sendRelayMessage error:', e);
      return { success: false, error: e?.message || String(e) };
    }
  },

  /**
   * Fetches transient encrypted items from Cloudflare D1 relay (Signed Auth) and opens WD1 / WD1M envelopes
   * strictly verifying inner P-256 sender signature, blind_id <-> pubKey binding, and ticketId.
   * Never returns unverified plaintext; sets `_decryptFailed: true` so caller refuses to ACK!
   */
  async fetchRelayInbox(params: {
    recipient_blind_id?: string;
    ticket_id?: string;
    is_founder?: boolean;
    allowed_logical_recipients?: string[];
  }): Promise<RelayInboxMessage[]> {
    try {
      const ownIdentity = await CryptoService.ensureDeviceIdentity();
      const q = new URLSearchParams();
      if (params.ticket_id) q.set('ticket_id', params.ticket_id);
      const querySuffix = q.toString() ? `?${q.toString()}` : '';

      const res = await signedApiFetch<{ success: boolean; messages?: RelayInboxMessage[] }>(
        `/api/relay/inbox${querySuffix}`,
        { method: 'GET', baseUrl: RELAY_BASE_URL }
      );
      if (!res.ok || !Array.isArray(res.data?.messages)) return [];

      const rawMessages = res.data!.messages!;
      return rawMessages.map((msg) => {
        if (msg.encrypted_payload === UNDELIVERED_MARK) return { ...msg, _undelivered: true };
        if (!msg.encrypted_payload || !isWd1TextEnvelope(msg.encrypted_payload)) {
          return { ...msg, _decryptFailed: true };
        }
        const logicalRecipients = [
          ownIdentity.blindId,
          msg.recipient_blind_id,
          msg.enterprise_blind_id || '',
          ...(params.allowed_logical_recipients || []),
        ].filter(Boolean);

        const verified = openAndVerifySignedRelayMessage({
          ownBlindId: ownIdentity.blindId,
          ownPrivateKeyHex: ownIdentity.privateKeyHex,
          envelope: msg.encrypted_payload,
          expectedTicketId: msg.ticket_id,
          allowedLogicalRecipients: logicalRecipients,
        });

        if (!verified) {
          console.warn('[relayClient] WD1 decrypt/signature verification failed for msg:', msg.id);
          return { ...msg, _decryptFailed: true };
        }
        if (verified.senderBlindId !== String(msg.sender_blind_id || '').toLowerCase()) {
          console.warn('[relayClient] Sender blind_id mismatch on msg:', msg.id);
          return { ...msg, _decryptFailed: true };
        }

        // Cache verified sender's public key for replies
        _verifiedPubKeyCache.set(verified.senderBlindId, {
          pubKeyHex: verified.senderPubKey,
          ts: Date.now(),
        });

        // Deduplicate replay of identical inner msgId within session
        if (_processedMsgIds.has(verified.msgId)) {
          return {
            ...msg,
            encrypted_payload: verified.body,
            _decryptFailed: false,
            _verifiedSenderPubKey: verified.senderPubKey,
            _attachmentKeys: verified.attachmentKeys,
            _roomKeyHex: verified.roomKeyHex,
          };
        }
        _processedMsgIds.add(verified.msgId);

        return {
          ...msg,
          encrypted_payload: verified.body,
          _decryptFailed: false,
          _verifiedSenderPubKey: verified.senderPubKey,
          _attachmentKeys: verified.attachmentKeys,
          _roomKeyHex: verified.roomKeyHex,
        };
      });
    } catch (e) {
      console.warn('[relayClient] fetchRelayInbox error:', e);
      return [];
    }
  },

  /**
   * ACK Vaporization (Signed P-256 Auth): deletes message from D1 and unreferenced R2 blobs.
   */
  async confirmRelayAck(
    id: string,
    r2_key?: string | null,
    _admin_blind_id?: string | null,
    r2_keys?: string[] | null
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/relay/ack', {
        method: 'POST',
        baseUrl: RELAY_BASE_URL,
        body: { id, r2_key, r2_keys },
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  /**
   * 24 MB Multi-Part Chunked Binary R2 Upload with Random Per-File AES-256-GCM Key (`WDA1`).
   */
  async uploadRelayAttachmentChunked(params: {
    rawBytes: Uint8Array;
    ticketId: string;
    msgId: string;
    attId: string;
    tenantBlindId: string;
    attachmentCount: number;
    totalBytes: number;
    fileKeyHex?: string;
    pairIds?: RelayPairIds;
    actorRole?: string;
    clientPlatform?: 'desktop' | 'mobile' | 'web';
  }): Promise<{
    success: boolean;
    chunks: string[];
    fileKeyHex: string;
    total_size: number;
    sha256: string;
    error?: string;
    limitExceeded?: boolean;
  }> {
    const rawBytes = params.rawBytes;
    const digestHex = bytesToHex(sha256(rawBytes));
    const fileKeyHex = params.fileKeyHex || params.pairIds?.fileKeyHex || generateAttachmentKeyHex();
    const uploadedKeys: string[] = [];

    const safeTicket = (params.ticketId || 'tkt').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeMsg = (params.msgId || 'msg').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeAtt = (params.attId || 'att').replace(/[^a-zA-Z0-9._-]/g, '_');
    const totalChunks = Math.max(1, Math.ceil(rawBytes.length / R2_CHUNK_MAX_BYTES));

    const cleanupPartial = async () => {
      if (uploadedKeys.length === 0) return;
      try {
        await signedApiFetch('/api/relay/cleanup-chunks', {
          method: 'POST',
          baseUrl: RELAY_BASE_URL,
          body: { r2_keys: uploadedKeys },
        });
      } catch {}
    };

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * R2_CHUNK_MAX_BYTES;
      const end = Math.min(start + R2_CHUNK_MAX_BYTES, rawBytes.length);
      const plainSlice = rawBytes.subarray(start, end);
      const chunkKey = `tickets/${safeTicket}/${safeMsg}/${safeAtt}_p${String(idx).padStart(3, '0')}.enc`;
      const wireBytes = await encryptAttachmentBytesFastAsync(plainSlice, fileKeyHex);

      let chunkOk = false;
      let lastErr = 'Chunk upload failed';
      let limitHit = false;

      for (let attempt = 0; attempt < CHUNK_RETRY_DELAYS_MS.length; attempt++) {
        const delayMs = CHUNK_RETRY_DELAYS_MS[attempt];
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        try {
          const res = await signedApiFetch<{ r2_key?: string }>('/api/relay/upload-chunk', {
            method: 'POST',
            baseUrl: RELAY_BASE_URL,
            rawBytes: wireBytes,
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Chunk-Key': chunkKey,
              'X-Tenant-Blind-Id': params.tenantBlindId || '',
              'X-Total-Bytes': String(params.totalBytes || rawBytes.length),
              'X-Attachment-Count': String(params.attachmentCount || 1),
              'X-Actor-Role': params.actorRole || '',
              'X-Client-Platform': params.clientPlatform || 'mobile',
            },
          });
          if (res.ok) {
            uploadedKeys.push(res.data?.r2_key || chunkKey);
            chunkOk = true;
            break;
          }
          lastErr = res.error || 'Chunk upload failed';
          if (res.status === 413 || lastErr.includes('ERR_WORKER_ATTACHMENT_LIMIT_EXCEEDED')) {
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
          fileKeyHex,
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
      fileKeyHex,
      total_size: rawBytes.length,
      sha256: digestHex,
    };
  },

  /**
   * Downloads and decrypts multi-part R2 chunks using the random per-file AES-256-GCM key (`WDA1`).
   */
  async fetchRelayAttachmentChunks(
    chunks: string[],
    expectedSha256?: string | null,
    pairIds?: RelayPairIds
  ): Promise<Uint8Array | null> {
    if (!Array.isArray(chunks) || chunks.length === 0) return null;
    const fileKeyHex = pairIds?.fileKeyHex;
    if (!fileKeyHex) return null;

    const plainParts: Uint8Array[] = [];
    let totalLen = 0;

    for (const chunkKey of chunks) {
      try {
        const path = `/api/relay/attachment/${encodeURIComponent(chunkKey)}`;
        const fullUrl = `${RELAY_BASE_URL}${path}`;
        const authHeaders = await CryptoService.buildSignedHeaders('GET', fullUrl, null);
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 15000);
        const res = await fetch(fullUrl, {
          method: 'GET',
          headers: { ...authHeaders },
          signal: ctrl.signal,
        }).finally(() => clearTimeout(tid));
        if (!res.ok) return null;
        const bytes = new Uint8Array(await res.arrayBuffer());
        const plainSlice = await decryptAttachmentBytesFastAsync(bytes, fileKeyHex);
        if (!plainSlice) return null;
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
      await fetch(`${RELAY_BASE_URL}/audit/log`, {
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
   * Uploads base64 or JSON attachment to Cloudflare R2 encrypted with a random 32-byte per-file key (`WDA1`).
   * Returns `fileKeyHex` which the caller embeds inside the signed WD1 message envelope (`attachment_keys`).
   */
  async uploadRelayAttachmentBase64(
    base64Data: string,
    _contentType: string = 'application/octet-stream',
    pairIds?: RelayPairIds,
    chunkMeta?: {
      ticketId?: string;
      msgId?: string;
      attId?: string;
      tenantBlindId?: string;
      attachmentCount?: number;
      actorRole?: string;
    }
  ): Promise<{
    success: boolean;
    r2_key?: string;
    fileKeyHex?: string;
    chunks?: string[];
    sha256?: string;
    total_size?: number;
    error?: string;
  }> {
    try {
      const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
      const isJsonMulti = cleanBase64.trimStart().startsWith('[') || cleanBase64.trimStart().startsWith('{');
      const rawBytes = isJsonMulti ? utf8ToBytes(cleanBase64) : base64ToBytes(cleanBase64);
      const fileKeyHex = pairIds?.fileKeyHex || generateAttachmentKeyHex();

      if (rawBytes.length > R2_CHUNK_MAX_BYTES) {
        const chunkedRes = await relayClient.uploadRelayAttachmentChunked({
          rawBytes,
          ticketId: chunkMeta?.ticketId || 'tkt',
          msgId: chunkMeta?.msgId || `msg_${Date.now().toString(36)}`,
          attId: chunkMeta?.attId || `att_${Date.now().toString(36)}`,
          tenantBlindId: chunkMeta?.tenantBlindId || '',
          attachmentCount: chunkMeta?.attachmentCount || 1,
          totalBytes: rawBytes.length,
          fileKeyHex,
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
          fileKeyHex,
          chunks: chunkedRes.chunks,
          sha256: chunkedRes.sha256,
          total_size: chunkedRes.total_size,
        };
      }

      const sealedBytes = await encryptAttachmentBytesFastAsync(rawBytes, fileKeyHex);
      const res = await signedApiFetch<{ success: boolean; r2_key?: string }>(
        '/api/relay/upload-attachment',
        {
          method: 'POST',
          baseUrl: RELAY_BASE_URL,
          rawBytes: sealedBytes,
          headers: { 'Content-Type': 'application/octet-stream' },
        }
      );
      if (res.ok && res.data?.r2_key) {
        return {
          success: true,
          r2_key: res.data.r2_key,
          fileKeyHex,
          total_size: rawBytes.length,
        };
      }
      return { success: false, error: res.error || 'Attachment upload failed' };
    } catch (e: any) {
      return { success: false, error: e?.message || String(e) };
    }
  },

  decryptSpooledR2Base64(rawB64: string, pairIds?: RelayPairIds): string | null {
    if (!rawB64 || !pairIds?.fileKeyHex) return null;
    try {
      const sealedBytes = base64ToBytes(rawB64);
      const plainBytes = decryptAttachmentBytesWithFileKey(sealedBytes, pairIds.fileKeyHex);
      if (!plainBytes) return null;
      // Detect JSON multi-attachment array
      if (plainBytes.length > 0 && (plainBytes[0] === 0x5b || plainBytes[0] === 0x7b)) {
        try {
          const text = bytesToUtf8(plainBytes);
          JSON.parse(text);
          return text;
        } catch {}
      }
      return bytesToBase64(plainBytes);
    } catch {
      return null;
    }
  },

  async fetchRelayAttachment(r2Key: string, pairIds?: RelayPairIds): Promise<string | null> {
    try {
      const fileKeyHex = pairIds?.fileKeyHex;
      if (!fileKeyHex) return null;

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
            return isJsonText ? bytesToUtf8(verifiedBytes) : bytesToBase64(verifiedBytes);
          }
        } catch {}
      }

      const path = `/api/relay/attachment/${encodeURIComponent(r2Key)}?format=base64`;
      const res = await signedApiFetch<{ success: boolean; base64?: string }>(path, {
        method: 'GET',
        baseUrl: RELAY_BASE_URL,
      });
      if (res.ok && res.data?.base64) {
        return relayClient.decryptSpooledR2Base64(res.data.base64, pairIds);
      }
      return null;
    } catch (e: any) {
      console.warn('[relayClient] fetchRelayAttachment error:', e);
      return null;
    }
  },

  async sendRosterHeartbeat(params: {
    blind_id: string;
    enterprise_blind_id: string;
    unit_id?: string;
    app_id?: string;
    name?: string;
    categories?: string[] | string;
    open_tickets?: number;
    is_active?: number;
    snooze_until?: number;
    duty_status?: string;
  }): Promise<{
    success: boolean;
    is_active?: number;
    counter?: number;
    snooze_until?: number;
    duty_status?: string;
    error?: string;
  }> {
    try {
      const res = await signedApiFetch<any>('/api/roster/heartbeat', {
        method: 'POST',
        baseUrl: RELAY_BASE_URL,
        body: params,
      });
      if (res.ok && res.data) return res.data;
      return { success: false, error: res.error };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  },

  async syncUserBinding(params: {
    enterprise_blind_id: string;
    org_pub?: string | null;
    unit_id?: string | null;
    app_id?: string | null;
  }): Promise<{ success: boolean; error?: string }> {
    try {
      if (!params.enterprise_blind_id || params.enterprise_blind_id === 'default' || params.enterprise_blind_id === 'all') {
        return { success: false, error: 'Invalid enterprise_blind_id' };
      }
      const res = await signedApiFetch<any>('/api/users/sync-binding', {
        method: 'POST',
        baseUrl: RELAY_BASE_URL,
        body: {
          enterprise_blind_id: params.enterprise_blind_id,
          org_pub: params.org_pub || '',
          unit_id: params.unit_id || 'default',
          app_id: params.app_id || 'whitedesk',
        },
      });
      if (res.ok && res.data?.success) return { success: true };
      return { success: false, error: res.error || res.data?.error };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  },

  async allocateTicketAdmin(params: {
    enterprise_blind_id: string;
    unit_id?: string;
    app_id?: string;
    category?: string;
    root_support?: boolean;
    ticket_id?: string;
    /** SLA timeout: the admin who did not answer in time and must not get the ticket again */
    reassign_from?: string;
  }): Promise<{
    success: boolean;
    assigned_admin_blind_id: string;
    assigned_admin_pub_key?: string | null;
    target_enterprise_blind_id?: string | null;
    name?: string | null;
    counter?: number;
    open_tickets?: number;
    sla_minutes?: number;
    error?: string;
  }> {
    try {
      const res = await signedApiFetch<any>('/api/tickets/allocate', {
        method: 'POST',
        baseUrl: RELAY_BASE_URL,
        body: params,
      });
      if (res.ok && res.data) {
        if (res.data.assigned_admin_blind_id && res.data.assigned_admin_pub_key) {
          const pub = String(res.data.assigned_admin_pub_key).toLowerCase();
          if (isValidP256PublicKey(pub) && computeBlindIdFromPublicKey(pub) === res.data.assigned_admin_blind_id) {
            _verifiedPubKeyCache.set(res.data.assigned_admin_blind_id, { pubKeyHex: pub, ts: Date.now() });
          }
        }
        return res.data;
      }
      return { success: false, assigned_admin_blind_id: 'unassigned', error: res.error };
    } catch (e: any) {
      return { success: false, assigned_admin_blind_id: 'unassigned', error: e?.message };
    }
  },

  async claimNextPoolTicket(params: {
    enterprise_blind_id: string;
    admin_blind_id: string;
    admin_name?: string;
  }): Promise<{ success: boolean; claimed: boolean; ticket_id?: string; item?: any }> {
    try {
      const res = await signedApiFetch<any>('/api/tickets/claim-next-pool', {
        method: 'POST',
        baseUrl: RELAY_BASE_URL,
        body: params,
      });
      if (res.ok && res.data) {
        if (res.data.claimed && res.data.item && isWd1TextEnvelope(res.data.item.encrypted_payload)) {
          const ownIdentity = await CryptoService.ensureDeviceIdentity();
          const verified = openAndVerifySignedRelayMessage({
            ownBlindId: ownIdentity.blindId,
            ownPrivateKeyHex: ownIdentity.privateKeyHex,
            envelope: res.data.item.encrypted_payload,
            expectedTicketId: res.data.item.ticket_id,
            allowedLogicalRecipients: [ownIdentity.blindId, params.enterprise_blind_id, 'unassigned'],
          });
          if (verified) {
            res.data.item.encrypted_payload = verified.body;
            res.data.item._attachmentKeys = verified.attachmentKeys;
          }
        }
        return res.data;
      }
      return { success: false, claimed: false };
    } catch (e) {
      console.warn('[relayClient] claimNextPoolTicket error:', e);
      return { success: false, claimed: false };
    }
  },

  /**
   * SLA timeout: seals the ticket for the next admin and the notice for the other side (owner or late admin).
   * Both are stored together or not at all; fails closed when a public key is missing.
   */
  async reissueTwinTickets(params: {
    ticket_id: string;
    old_admin_blind_id: string;
    enterprise_blind_id?: string | null;
    to_new_admin: {
      recipient_blind_id: string;
      recipient_pub_key?: string | null;
      body: string;
      attachment_r2_key?: string | null;
      attachment_keys?: Record<string, string>;
    };
    notice: { recipient_blind_id: string; body: string };
  }): Promise<{ success: boolean; error?: string; status?: number }> {
    try {
      const own = await CryptoService.ensureDeviceIdentity();
      const seal = async (recipient: string, body: string, knownPub?: string | null, attachmentKeys?: Record<string, string>) => {
        const pub = (knownPub || (await resolveVerifiedRecipientPublicKey(recipient, params.enterprise_blind_id)) || '').toLowerCase();
        if (!isValidP256PublicKey(pub) || computeBlindIdFromPublicKey(pub) !== recipient) return null;
        const id = `msg_${bytesToHex(sha256(utf8ToBytes(`${params.ticket_id}:${recipient}:${Date.now()}:${Math.random()}`))).slice(0, 16)}`;
        return {
          id,
          ticket_id: params.ticket_id,
          recipient_blind_id: recipient,
          encrypted_payload: sealSignedRelayMessage({
            ticketId: params.ticket_id,
            msgId: id,
            senderPrivateKeyHex: own.privateKeyHex,
            senderPublicKeyHex: own.publicKeyHex,
            recipientBlindId: recipient,
            recipientPublicKeyHex: pub,
            body,
            attachmentKeys,
          }),
        };
      };
      const next = params.to_new_admin;
      const twinA = await seal(next.recipient_blind_id.toLowerCase(), next.body, next.recipient_pub_key, next.attachment_keys);
      const twinB = await seal(params.notice.recipient_blind_id.toLowerCase(), params.notice.body);
      if (!twinA || !twinB) return { success: false, error: 'ERR_WD1_RECIPIENT_PUBKEY_UNAVAILABLE' };
      const res = await signedApiFetch<any>('/api/tickets/reissue-twin', {
        method: 'POST',
        baseUrl: RELAY_BASE_URL,
        body: {
          twin_a: { ...twinA, attachment_r2_key: next.attachment_r2_key || null },
          twin_b: twinB,
          old_admin_blind_id: params.old_admin_blind_id,
          enterprise_blind_id: params.enterprise_blind_id,
        },
      });
      return { success: Boolean(res.ok && res.data?.success), error: res.error, status: res.status };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  },

  async fetchAdminRoster(enterpriseBlindId: string): Promise<any[]> {
    try {
      const res = await signedApiFetch<{ success: boolean; roster?: any[] }>(
        `/api/roster/list?enterprise_blind_id=${encodeURIComponent(enterpriseBlindId)}`,
        { method: 'GET', baseUrl: RELAY_BASE_URL }
      );
      if (res.ok && Array.isArray(res.data?.roster)) {
        return res.data!.roster!;
      }
      return [];
    } catch (e) {
      console.warn('[relayClient] fetchAdminRoster error:', e);
      return [];
    }
  },
};

export default relayClient;
