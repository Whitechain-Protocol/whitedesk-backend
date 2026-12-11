/**
 * WhiteDesk Sovereign Cryptographic Envelope & Authority Engine (`WD1`)
 * ---------------------------------------------------------------------------
 * Pure `@noble/*` implementation (zero reliance on `crypto.subtle` in React Native,
 * 100% portable across Hermes, Node 24, and Cloudflare Workers).
 *
 * 1. Identity & Blind ID:
 *    - Every device holds a NIST P-256 keypair derived from a 12-word BIP-39 mnemonic.
 *    - Compressed public key = 33 bytes (66 lowercase hex chars, `02`/`03` prefix).
 *    - `blind_id` = `'blind_' + HMAC_SHA256(DEFAULT_SYSTEM_SALT, pubKeyHex66).slice(0, 32)`.
 *
 * 2. Signed HTTP Request (`whitedesk-auth-v1`):
 *    - Canonical string:
 *      `whitedesk-auth-v1\n<METHOD>\n<PATH_AND_QUERY>\n<BODY_SHA256_HEX>\n<BLIND_ID>\n<TS_MS>\n<NONCE_HEX32>`
 *    - Signed with P-256 ECDSA (`p256.sign(sha256(utf8), privKey)` -> 64-byte compact R||S hex).
 *
 * 3. `WD1` E2EE Envelope:
 *    - Ephemeral P-256 keypair (`33B` compressed public key).
 *    - ECDH shared secret: 32-byte X coordinate ONLY (`p256.getSharedSecret(priv, pub, true).subarray(1)`),
 *      guaranteeing byte-for-byte parity with Android `javax.crypto.KeyAgreement("ECDH")`.
 *    - `hkdf(sha256, sharedX32, ephemeralPub33, utf8("whitedesk-desk-v1|WD1|aes-256-gcm"), 32)`.
 *    - AES-256-GCM (`12B` CSPRNG IV, `16B` tag, AAD = `utf8("WD1")`).
 *    - Binary container: `[1B version=1][33B ephPub][12B iv][ciphertext || 16B tag]`.
 *    - Text envelope: `"WD1:" + hex(container)`.
 *    - Multi-recipient envelope (`WD1M:`): wraps a random 32-byte content key (`cek`) individually
 *      via `WD1:` for each verified recipient (used for unassigned pool tickets and discussions).
 *
 * 4. Root-Anchored Signed Admin Roster:
 *    - Root (`WDRUN_ROOT_SIGN_PUBKEY`) signs Founder -> Founder signs Global Admin ->
 *      Global Admin (or Founder) signs Enterprise Admins.
 */

import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { gcm } from '@noble/ciphers/aes.js';
import { utf8ToBytes, bytesToUtf8, bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';

export const DEFAULT_SYSTEM_SALT = 'WhiteDesk_ZeroKnowledge_Salt_2026_Secure';
export const WD_AUTH_VERSION = 'whitedesk-auth-v1';
export const WD1_ENVELOPE_VERSION = 1;
export const WD1_PREFIX = 'WD1:';
export const WD1_MULTI_PREFIX = 'WD1M:';
export const WD1_BIN_ATT_MAGIC = new Uint8Array([0x57, 0x44, 0x41, 0x31]); // "WDA1"

/**
 * Embedded wdrun Root Signing Public Key (compressed P-256, 66 hex).
 * Private key resides strictly on the local wdrun machine (`tenants/.wdrun_authority_keys.json`, gitignored).
 */
export const WDRUN_ROOT_SIGN_PUBKEY =
  '03ce3319361ade0fe574463502f03cec0a2cb260d96179c14cebccddd4a33f930f';

/**
 * Embedded wdrun Code-Wrapping Public Key (compressed P-256, 66 hex).
 * Used by the server to seal invite/recovery codes (`WD1:`) so D1 holds zero plaintext codes
 * while `wdrun` can still display unexpired codes & QR images locally.
 */
export const WDRUN_DEFAULT_CODE_WRAP_PUBKEY =
  '03591712016ca9bb2159551a84dc47fd11826c19be145afc2d009f6741989159d0';

const WD1_AAD = utf8ToBytes('WD1');
const WD1_KDF_INFO = utf8ToBytes('whitedesk-desk-v1|WD1|aes-256-gcm');
const WDA1_AAD = utf8ToBytes('WDA1');

const P256_PRIV_BYTES = 32;
const P256_PUB_BYTES = 33;
const AES_KEY_BYTES = 32;
const AES_IV_BYTES = 12;
const AES_TAG_BYTES = 16;
const WD1_HEADER_BYTES = 1 + P256_PUB_BYTES + AES_IV_BYTES; // 46
const WD1_MIN_BYTES = WD1_HEADER_BYTES + AES_TAG_BYTES; // 62

let _customRng: ((len: number) => Uint8Array) | null = null;

export function registerSecureRandomProvider(fn: (len: number) => Uint8Array): void {
  _customRng = fn;
}

export function csprngBytes(length: number): Uint8Array {
  if (_customRng) {
    return _customRng(length);
  }
  const c = (globalThis as any).crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const out = new Uint8Array(length);
    c.getRandomValues(out);
    return out;
  }
  throw new Error('ERR_CSPRNG_UNAVAILABLE');
}

export function csprngHex(byteLength: number): string {
  return bytesToHex(csprngBytes(byteLength));
}

export function hexToBytesStrict(hex: string, expectedBytes?: number): Uint8Array | null {
  const clean = String(hex ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) return null;
  if (expectedBytes !== undefined && clean.length !== expectedBytes * 2) return null;
  try {
    return hexToBytes(clean);
  } catch {
    return null;
  }
}

/**
 * Validates that `pubKeyHex` is a genuine 33-byte compressed NIST P-256 point on the curve.
 */
export function isValidP256PublicKey(pubKeyHex: string): boolean {
  const bytes = hexToBytesStrict(pubKeyHex, P256_PUB_BYTES);
  if (!bytes) return false;
  if (bytes[0] !== 0x02 && bytes[0] !== 0x03) return false;
  try {
    if (typeof (p256 as any).utils?.isValidPublicKey === 'function') {
      return (p256 as any).utils.isValidPublicKey(bytes, true) === true;
    }
    (p256 as any).Point.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

export function isValidP256PrivateKey(privKeyHex: string): boolean {
  const bytes = hexToBytesStrict(privKeyHex, P256_PRIV_BYTES);
  if (!bytes) return false;
  try {
    if (typeof (p256 as any).utils?.isValidPrivateKey === 'function') {
      return (p256 as any).utils.isValidPrivateKey(bytes) === true;
    }
    if (typeof (p256 as any).utils?.isValidSecretKey === 'function') {
      return (p256 as any).utils.isValidSecretKey(bytes) === true;
    }
    p256.getPublicKey(bytes, true);
    return true;
  } catch {
    return false;
  }
}

/**
 * Strict Blind ID derivation from a validated 66-hex compressed P-256 public key.
 * Output format: `blind_<32_lowercase_hex>`.
 * Throws if `pubKeyHex` is not a valid P-256 public key.
 */
export function computeBlindIdFromPublicKey(
  pubKeyHex: string,
  salt: string = DEFAULT_SYSTEM_SALT
): string {
  const cleanPub = String(pubKeyHex ?? '').trim().toLowerCase();
  if (!isValidP256PublicKey(cleanPub)) {
    throw new Error('ERR_INVALID_P256_PUBLIC_KEY');
  }
  const digest = hmac(sha256, utf8ToBytes(salt), utf8ToBytes(cleanPub));
  return 'blind_' + bytesToHex(digest).slice(0, 32);
}

/**
 * Normalizes an existing `blind_<32hex>` / `ent_*` identifier OR derives a `blind_id`
 * from a valid 66-hex P-256 public key. Rejects arbitrary strings so fake strings
 * can no longer forge a `blind_id`.
 */
export function normalizeOrDeriveBlindId(
  idOrPubKey: string,
  salt: string = DEFAULT_SYSTEM_SALT
): string {
  if (!idOrPubKey) return '';
  const clean = String(idOrPubKey).trim().toLowerCase();
  if (/^blind_[0-9a-f]{32}$/.test(clean) || clean === 'blind_thewhite_root') {
    return clean;
  }
  if (clean.startsWith('ent_')) {
    return clean;
  }
  if (isValidP256PublicKey(clean)) {
    return computeBlindIdFromPublicKey(clean, salt);
  }
  return '';
}

export function sha256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? utf8ToBytes(data) : data;
  return bytesToHex(sha256(bytes));
}

/* ========================================================================== */
/* P-256 ECDSA SIGNATURES (Compact 64-byte R||S hex)                          */
/* ========================================================================== */

export function signUtf8WithP256(text: string, privateKeyHex: string): string {
  const priv = hexToBytesStrict(privateKeyHex, P256_PRIV_BYTES);
  if (!priv) throw new Error('ERR_INVALID_P256_PRIVATE_KEY');
  const digest = sha256(utf8ToBytes(text));
  const sig = p256.sign(digest, priv, { prehash: false } as any);
  if (sig instanceof Uint8Array) {
    return bytesToHex(sig);
  }
  if (typeof (sig as any).toCompactHex === 'function') {
    return (sig as any).toCompactHex();
  }
  if (typeof (sig as any).toCompactRawBytes === 'function') {
    return bytesToHex((sig as any).toCompactRawBytes());
  }
  return bytesToHex(sig as unknown as Uint8Array);
}

export function verifyUtf8WithP256(
  text: string,
  signatureHex: string,
  publicKeyHex: string
): boolean {
  try {
    if (!isValidP256PublicKey(publicKeyHex)) return false;
    const pub = hexToBytesStrict(publicKeyHex, P256_PUB_BYTES);
    const sig = hexToBytesStrict(signatureHex);
    if (!pub || !sig || (sig.length !== 64 && sig.length < 68)) return false;
    const digest = sha256(utf8ToBytes(text));
    return p256.verify(sig, digest, pub, { prehash: false } as any) === true;
  } catch {
    return false;
  }
}

/* ========================================================================== */
/* REQUEST SIGNING (`whitedesk-auth-v1` — Section 7.2)                        */
/* ========================================================================== */

export interface SignedRequestHeaders {
  'X-WD-Blind-Id': string;
  'X-WD-Public-Key': string;
  'X-WD-Timestamp': string;
  'X-WD-Nonce': string;
  'X-WD-Signature': string;
}

export function buildCanonicalAuthString(params: {
  method: string;
  pathWithQuery: string;
  bodySha256Hex: string;
  blindId: string;
  timestampMs: string | number;
  nonceHex: string;
}): string {
  return [
    WD_AUTH_VERSION,
    params.method.trim().toUpperCase(),
    params.pathWithQuery.trim(),
    params.bodySha256Hex.trim().toLowerCase(),
    params.blindId.trim().toLowerCase(),
    String(params.timestampMs).trim(),
    params.nonceHex.trim().toLowerCase(),
  ].join('\n');
}

export function createSignedRequestHeaders(params: {
  method: string;
  urlOrPath: string;
  body?: string | Uint8Array | null;
  privateKeyHex: string;
  publicKeyHex?: string;
  timestampMs?: number;
  nonceHex?: string;
}): SignedRequestHeaders {
  const privBytes = hexToBytesStrict(params.privateKeyHex, P256_PRIV_BYTES);
  if (!privBytes) throw new Error('ERR_INVALID_P256_PRIVATE_KEY');
  const pubHex = (
    params.publicKeyHex && isValidP256PublicKey(params.publicKeyHex)
      ? params.publicKeyHex
      : bytesToHex(p256.getPublicKey(privBytes, true))
  ).toLowerCase();
  const blindId = computeBlindIdFromPublicKey(pubHex);

  let pathWithQuery = params.urlOrPath;
  if (/^https?:\/\//i.test(params.urlOrPath)) {
    const parsed = new URL(params.urlOrPath);
    pathWithQuery = parsed.pathname + parsed.search;
  } else if (!pathWithQuery.startsWith('/')) {
    pathWithQuery = '/' + pathWithQuery;
  }

  const bodyBytes =
    params.body === undefined || params.body === null
      ? new Uint8Array(0)
      : typeof params.body === 'string'
      ? utf8ToBytes(params.body)
      : params.body;
  const bodySha256Hex = sha256Hex(bodyBytes);
  const ts = params.timestampMs ?? Date.now();
  const nonce = (params.nonceHex ?? csprngHex(16)).toLowerCase();

  const canonical = buildCanonicalAuthString({
    method: params.method,
    pathWithQuery,
    bodySha256Hex,
    blindId,
    timestampMs: ts,
    nonceHex: nonce,
  });
  const sig = signUtf8WithP256(canonical, params.privateKeyHex);

  return {
    'X-WD-Blind-Id': blindId,
    'X-WD-Public-Key': pubHex,
    'X-WD-Timestamp': String(ts),
    'X-WD-Nonce': nonce,
    'X-WD-Signature': sig,
  };
}

/* ========================================================================== */
/* `WD1` ENVELOPE ENGINE (Section 7.3 — 32B ECDH X + HKDF + AES-256-GCM)      */
/* ========================================================================== */

export function generateEphemeralP256KeyPair(): { privateKeyHex: string; publicKeyHex: string } {
  const priv = p256.utils.randomSecretKey(csprngBytes(48));
  const pub = p256.getPublicKey(priv, true);
  return {
    privateKeyHex: bytesToHex(priv),
    publicKeyHex: bytesToHex(pub),
  };
}

/**
 * Derives 32-byte AES-256 key via P-256 ECDH (32-byte X coordinate ONLY, first prefix byte dropped!)
 * + HKDF-SHA256 (`salt = ephemeralPublicKey33`, `info = "whitedesk-desk-v1|WD1|aes-256-gcm"`).
 */
export function deriveWd1WrapKey(
  ownPrivateKeyHex: string,
  peerPublicKeyHex: string,
  ephemeralPublicKey33: Uint8Array
): Uint8Array {
  const own = hexToBytesStrict(ownPrivateKeyHex, P256_PRIV_BYTES);
  const peer = hexToBytesStrict(peerPublicKeyHex, P256_PUB_BYTES);
  if (!own || !peer || !isValidP256PublicKey(peerPublicKeyHex)) {
    throw new Error('ERR_WD1_INVALID_KEY');
  }
  const shared33 = p256.getSharedSecret(own, peer, true);
  if (shared33.length !== 33) {
    throw new Error('ERR_WD1_ECDH_LEN');
  }
  // CRITICAL (Section 7.3): Drop prefix byte 0x02/0x03 so 32-byte X matches Android KeyAgreement("ECDH")
  const sharedX32 = shared33.subarray(1, 33);
  return hkdf(sha256, sharedX32, ephemeralPublicKey33, WD1_KDF_INFO, AES_KEY_BYTES);
}

export function sealBytesToPublicKey(
  recipientPublicKeyHex: string,
  plaintext: Uint8Array
): Uint8Array {
  if (!isValidP256PublicKey(recipientPublicKeyHex)) {
    throw new Error('ERR_WD1_INVALID_RECIPIENT_PUBKEY');
  }
  const eph = generateEphemeralP256KeyPair();
  const ephPub33 = hexToBytesStrict(eph.publicKeyHex, P256_PUB_BYTES)!;
  const iv12 = csprngBytes(AES_IV_BYTES);
  const key32 = deriveWd1WrapKey(eph.privateKeyHex, recipientPublicKeyHex, ephPub33);
  const ctWithTag = gcm(key32, iv12, WD1_AAD).encrypt(plaintext);

  const out = new Uint8Array(WD1_HEADER_BYTES + ctWithTag.length);
  out[0] = WD1_ENVELOPE_VERSION;
  out.set(ephPub33, 1);
  out.set(iv12, 1 + P256_PUB_BYTES);
  out.set(ctWithTag, WD1_HEADER_BYTES);
  return out;
}

export function openBytesWithPrivateKey(
  privateKeyHex: string,
  container: Uint8Array
): Uint8Array | null {
  try {
    if (!(container instanceof Uint8Array) || container.length < WD1_MIN_BYTES) return null;
    if (container[0] !== WD1_ENVELOPE_VERSION) return null;
    const ephPub33 = container.subarray(1, 1 + P256_PUB_BYTES);
    const ephPubHex = bytesToHex(ephPub33);
    if (!isValidP256PublicKey(ephPubHex)) return null;
    const iv12 = container.subarray(1 + P256_PUB_BYTES, WD1_HEADER_BYTES);
    const ctWithTag = container.subarray(WD1_HEADER_BYTES);
    const key32 = deriveWd1WrapKey(privateKeyHex, ephPubHex, ephPub33);
    return gcm(key32, iv12, WD1_AAD).decrypt(ctWithTag);
  } catch {
    return null;
  }
}

export function sealTextToPublicKey(recipientPublicKeyHex: string, plainText: string): string {
  const container = sealBytesToPublicKey(recipientPublicKeyHex, utf8ToBytes(plainText));
  return WD1_PREFIX + bytesToHex(container);
}

export function openTextWithPrivateKey(privateKeyHex: string, envelope: string): string | null {
  const clean = String(envelope ?? '').trim();
  if (!clean.startsWith(WD1_PREFIX)) return null;
  const container = hexToBytesStrict(clean.slice(WD1_PREFIX.length));
  if (!container) return null;
  const plain = openBytesWithPrivateKey(privateKeyHex, container);
  if (!plain) return null;
  try {
    return bytesToUtf8(plain);
  } catch {
    return null;
  }
}

export function isWd1TextEnvelope(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const clean = value.trim();
  if (clean.startsWith(WD1_PREFIX)) {
    const bytes = hexToBytesStrict(clean.slice(WD1_PREFIX.length));
    return !!bytes && bytes.length >= WD1_MIN_BYTES && bytes[0] === WD1_ENVELOPE_VERSION;
  }
  if (clean.startsWith(WD1_MULTI_PREFIX)) {
    try {
      const parsed = JSON.parse(clean.slice(WD1_MULTI_PREFIX.length));
      if (!parsed || parsed.v !== 1 || typeof parsed.iv !== 'string' || typeof parsed.ct !== 'string') {
        return false;
      }
      if (!Array.isArray(parsed.wraps) || parsed.wraps.length === 0) return false;
      return parsed.wraps.every(
        (w: any) =>
          w &&
          typeof w.to === 'string' &&
          typeof w.env === 'string' &&
          w.env.startsWith(WD1_PREFIX)
      );
    } catch {
      return false;
    }
  }
  return false;
}

/* ========================================================================== */
/* MULTI-RECIPIENT `WD1M:` ENVELOPE (Pool Tickets & Discussions)              */
/* ========================================================================== */

export interface Wd1RecipientTarget {
  blindId: string;
  publicKeyHex: string;
}

export function sealTextToMultipleRecipients(
  recipients: Wd1RecipientTarget[],
  plainText: string
): string {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw new Error('ERR_WD1M_NO_RECIPIENTS');
  }
  const seen = new Set<string>();
  const validTargets: Wd1RecipientTarget[] = [];
  for (const r of recipients) {
    if (!r || !r.publicKeyHex || !isValidP256PublicKey(r.publicKeyHex)) {
      throw new Error('ERR_WD1M_INVALID_RECIPIENT_KEY');
    }
    const derivedBlind = computeBlindIdFromPublicKey(r.publicKeyHex);
    if (r.blindId && r.blindId !== derivedBlind) {
      throw new Error('ERR_WD1M_BLIND_ID_KEY_MISMATCH');
    }
    if (!seen.has(derivedBlind)) {
      seen.add(derivedBlind);
      validTargets.push({ blindId: derivedBlind, publicKeyHex: r.publicKeyHex.toLowerCase() });
    }
  }

  const cek32 = csprngBytes(AES_KEY_BYTES);
  const iv12 = csprngBytes(AES_IV_BYTES);
  const ctBytes = gcm(cek32, iv12, WD1_AAD).encrypt(utf8ToBytes(plainText));

  const wraps = validTargets.map((t) => ({
    to: t.blindId,
    env: WD1_PREFIX + bytesToHex(sealBytesToPublicKey(t.publicKeyHex, cek32)),
  }));

  return (
    WD1_MULTI_PREFIX +
    JSON.stringify({
      v: 1,
      iv: bytesToHex(iv12),
      ct: bytesToHex(ctBytes),
      wraps,
    })
  );
}

export function openMultiRecipientTextWithPrivateKey(
  ownBlindId: string,
  privateKeyHex: string,
  multiEnvelope: string
): string | null {
  try {
    const clean = String(multiEnvelope ?? '').trim();
    if (!clean.startsWith(WD1_MULTI_PREFIX)) return null;
    const parsed = JSON.parse(clean.slice(WD1_MULTI_PREFIX.length));
    if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.wraps)) return null;

    const iv12 = hexToBytesStrict(parsed.iv, AES_IV_BYTES);
    const ctBytes = hexToBytesStrict(parsed.ct);
    if (!iv12 || !ctBytes || ctBytes.length < AES_TAG_BYTES) return null;

    const normOwn = ownBlindId.trim().toLowerCase();
    const candidates = parsed.wraps.filter(
      (w: any) => w && typeof w.env === 'string' && (!normOwn || String(w.to || '').toLowerCase() === normOwn)
    );
    const tryList = candidates.length > 0 ? candidates : parsed.wraps;

    for (const w of tryList) {
      if (!w || typeof w.env !== 'string' || !w.env.startsWith(WD1_PREFIX)) continue;
      const wrapContainer = hexToBytesStrict(w.env.slice(WD1_PREFIX.length));
      if (!wrapContainer) continue;
      const cek = openBytesWithPrivateKey(privateKeyHex, wrapContainer);
      if (cek && cek.length === AES_KEY_BYTES) {
        const plain = gcm(cek, iv12, WD1_AAD).decrypt(ctBytes);
        return bytesToUtf8(plain);
      }
    }
    return null;
  } catch {
    return null;
  }
}

/* ========================================================================== */
/* SIGNED INNER MESSAGE ENVELOPE (Section 7.3 — Sender Auth & Integrity)      */
/* ========================================================================== */

export interface SignedInnerRelayPayload {
  v: 1;
  ticketId: string;
  msgId: string;
  senderBlindId: string;
  senderPubKey: string;
  recipientBlindId: string;
  ts: number;
  body: string;
  attachmentKeys?: Record<string, string>;
  roomKeyHex?: string;
  sig: string;
}

function canonicalInnerPayloadString(p: Omit<SignedInnerRelayPayload, 'sig'>): string {
  const attPart = p.attachmentKeys
    ? JSON.stringify(
        Object.keys(p.attachmentKeys)
          .sort()
          .reduce((acc: Record<string, string>, k) => {
            acc[k] = p.attachmentKeys![k];
            return acc;
          }, {})
      )
    : '';
  return [
    'whitedesk-msg-v1',
    p.ticketId,
    p.msgId,
    p.senderBlindId.toLowerCase(),
    p.senderPubKey.toLowerCase(),
    p.recipientBlindId.toLowerCase(),
    String(p.ts),
    attPart,
    p.roomKeyHex || '',
    sha256Hex(p.body),
  ].join('\n');
}

export function buildSignedInnerPayload(params: {
  ticketId: string;
  msgId: string;
  senderPrivateKeyHex: string;
  senderPublicKeyHex?: string;
  recipientBlindId: string;
  body: string;
  attachmentKeys?: Record<string, string>;
  roomKeyHex?: string;
  ts?: number;
}): SignedInnerRelayPayload {
  const privBytes = hexToBytesStrict(params.senderPrivateKeyHex, P256_PRIV_BYTES);
  if (!privBytes) throw new Error('ERR_INVALID_SENDER_PRIVATE_KEY');
  const senderPubKey = (
    params.senderPublicKeyHex && isValidP256PublicKey(params.senderPublicKeyHex)
      ? params.senderPublicKeyHex
      : bytesToHex(p256.getPublicKey(privBytes, true))
  ).toLowerCase();
  const senderBlindId = computeBlindIdFromPublicKey(senderPubKey);
  const ts = params.ts ?? Date.now();

  const unsigned: Omit<SignedInnerRelayPayload, 'sig'> = {
    v: 1,
    ticketId: String(params.ticketId).trim(),
    msgId: String(params.msgId).trim(),
    senderBlindId,
    senderPubKey,
    recipientBlindId: String(params.recipientBlindId).trim().toLowerCase(),
    ts,
    body: params.body,
    ...(params.attachmentKeys && Object.keys(params.attachmentKeys).length > 0
      ? { attachmentKeys: params.attachmentKeys }
      : {}),
    ...(params.roomKeyHex ? { roomKeyHex: params.roomKeyHex } : {}),
  };

  const sig = signUtf8WithP256(canonicalInnerPayloadString(unsigned), params.senderPrivateKeyHex);
  return { ...unsigned, sig };
}

export function verifySignedInnerPayload(
  rawJson: string,
  expectedTicketId?: string,
  expectedRecipientIds?: string[]
): SignedInnerRelayPayload | null {
  try {
    const p = JSON.parse(rawJson) as SignedInnerRelayPayload;
    if (!p || p.v !== 1 || !p.ticketId || !p.msgId || !p.senderBlindId || !p.senderPubKey || !p.sig) {
      return null;
    }
    if (!isValidP256PublicKey(p.senderPubKey)) return null;
    const derivedSenderBlind = computeBlindIdFromPublicKey(p.senderPubKey);
    if (derivedSenderBlind !== p.senderBlindId.toLowerCase()) return null;

    if (expectedTicketId && p.ticketId !== expectedTicketId) {
      return null;
    }
    if (Array.isArray(expectedRecipientIds) && expectedRecipientIds.length > 0) {
      const allowed = new Set(expectedRecipientIds.map((x) => x.toLowerCase()));
      if (!allowed.has(p.recipientBlindId.toLowerCase())) {
        return null;
      }
    }

    const { sig, ...unsigned } = p;
    if (!verifyUtf8WithP256(canonicalInnerPayloadString(unsigned), sig, p.senderPubKey)) {
      return null;
    }
    return p;
  } catch {
    return null;
  }
}

/**
 * Seals a signed inner message to a single recipient's verified P-256 public key.
 * Verifies `computeBlindIdFromPublicKey(recipientPubKey) === expectedRecipientBlindId` before encrypting!
 */
export function sealSignedRelayMessage(params: {
  ticketId: string;
  msgId: string;
  senderPrivateKeyHex: string;
  senderPublicKeyHex?: string;
  recipientBlindId: string;
  recipientPublicKeyHex: string;
  body: string;
  attachmentKeys?: Record<string, string>;
  ts?: number;
}): string {
  const derivedRecipient = computeBlindIdFromPublicKey(params.recipientPublicKeyHex);
  if (params.recipientBlindId.trim().toLowerCase() !== derivedRecipient) {
    throw new Error('ERR_RECIPIENT_PUBKEY_BLIND_ID_MISMATCH');
  }
  const inner = buildSignedInnerPayload({
    ticketId: params.ticketId,
    msgId: params.msgId,
    senderPrivateKeyHex: params.senderPrivateKeyHex,
    senderPublicKeyHex: params.senderPublicKeyHex,
    recipientBlindId: derivedRecipient,
    body: params.body,
    attachmentKeys: params.attachmentKeys,
    ts: params.ts,
  });
  return sealTextToPublicKey(params.recipientPublicKeyHex, JSON.stringify(inner));
}

/**
 * Seals a signed inner message to multiple verified recipients (pool ticket or discussion).
 */
export function sealSignedRelayMessageMulti(params: {
  ticketId: string;
  msgId: string;
  senderPrivateKeyHex: string;
  senderPublicKeyHex?: string;
  logicalRecipientId: string; // enterprise_blind_id or thread_id
  recipients: Wd1RecipientTarget[];
  body: string;
  attachmentKeys?: Record<string, string>;
  roomKeyHex?: string;
  ts?: number;
}): string {
  const inner = buildSignedInnerPayload({
    ticketId: params.ticketId,
    msgId: params.msgId,
    senderPrivateKeyHex: params.senderPrivateKeyHex,
    senderPublicKeyHex: params.senderPublicKeyHex,
    recipientBlindId: params.logicalRecipientId,
    body: params.body,
    attachmentKeys: params.attachmentKeys,
    roomKeyHex: params.roomKeyHex,
    ts: params.ts,
  });
  return sealTextToMultipleRecipients(params.recipients, JSON.stringify(inner));
}

/**
 * Opens either a `WD1:` or `WD1M:` relay envelope and strictly verifies the sender's P-256 signature,
 * sender blind_id <-> senderPubKey binding, ticketId, and recipient binding.
 */
export function openAndVerifySignedRelayMessage(params: {
  ownBlindId: string;
  ownPrivateKeyHex: string;
  envelope: string;
  expectedTicketId?: string;
  allowedLogicalRecipients?: string[];
}): SignedInnerRelayPayload | null {
  const clean = String(params.envelope ?? '').trim();
  let innerJson: string | null = null;
  if (clean.startsWith(WD1_PREFIX)) {
    innerJson = openTextWithPrivateKey(params.ownPrivateKeyHex, clean);
  } else if (clean.startsWith(WD1_MULTI_PREFIX)) {
    innerJson = openMultiRecipientTextWithPrivateKey(
      params.ownBlindId,
      params.ownPrivateKeyHex,
      clean
    );
  }
  if (!innerJson) return null;

  const allowed = [
    params.ownBlindId.toLowerCase(),
    ...(params.allowedLogicalRecipients || []).map((x) => x.toLowerCase()),
  ].filter(Boolean);
  return verifySignedInnerPayload(innerJson, params.expectedTicketId, allowed);
}

/* ========================================================================== */
/* PER-FILE RANDOM AES-256-GCM ATTACHMENT ENCRYPTION (`WDA1`)                 */
/* ========================================================================== */

export function generateAttachmentKeyHex(): string {
  return csprngHex(AES_KEY_BYTES);
}

/**
 * Encrypts binary attachment bytes with a random 32-byte per-file key:
 * `[4B "WDA1"][12B IV][ciphertext || 16B tag]` (AAD = `"WDA1"`).
 */
export function encryptAttachmentBytesWithFileKey(
  plainBytes: Uint8Array,
  fileKeyHex: string
): Uint8Array {
  const key32 = hexToBytesStrict(fileKeyHex, AES_KEY_BYTES);
  if (!key32) throw new Error('ERR_WDA1_INVALID_FILE_KEY');
  const iv12 = csprngBytes(AES_IV_BYTES);
  const ct = gcm(key32, iv12, WDA1_AAD).encrypt(plainBytes);
  const out = new Uint8Array(4 + AES_IV_BYTES + ct.length);
  out.set(WD1_BIN_ATT_MAGIC, 0);
  out.set(iv12, 4);
  out.set(ct, 4 + AES_IV_BYTES);
  return out;
}

export function decryptAttachmentBytesWithFileKey(
  sealedBytes: Uint8Array,
  fileKeyHex: string
): Uint8Array | null {
  try {
    const key32 = hexToBytesStrict(fileKeyHex, AES_KEY_BYTES);
    if (!key32) return null;
    if (!(sealedBytes instanceof Uint8Array) || sealedBytes.length < 4 + AES_IV_BYTES + AES_TAG_BYTES) {
      return null;
    }
    if (
      sealedBytes[0] !== 0x57 ||
      sealedBytes[1] !== 0x44 ||
      sealedBytes[2] !== 0x41 ||
      sealedBytes[3] !== 0x31
    ) {
      return null;
    }
    const iv12 = sealedBytes.subarray(4, 4 + AES_IV_BYTES);
    const ct = sealedBytes.subarray(4 + AES_IV_BYTES);
    return gcm(key32, iv12, WDA1_AAD).decrypt(ct);
  } catch {
    return null;
  }
}

/**
 * Hardware-accelerated async `WDA1` binary attachment encryption (uses `crypto.subtle` AES-NI / ARMv8 CE
 * when available in Web/Worker/Node, falling back transparently to `@noble/ciphers` on Hermes).
 * Wire format is 100% byte-for-byte identical: `[4B "WDA1"][12B IV][ciphertext || 16B tag]`.
 */
export async function encryptAttachmentBytesFastAsync(
  plainBytes: Uint8Array,
  fileKeyHex: string
): Promise<Uint8Array> {
  const subtle = (globalThis as any).crypto?.subtle;
  if (subtle && typeof subtle.importKey === 'function' && typeof subtle.encrypt === 'function') {
    const key32 = hexToBytesStrict(fileKeyHex, AES_KEY_BYTES);
    if (!key32) throw new Error('ERR_WDA1_INVALID_FILE_KEY');
    const iv12 = csprngBytes(AES_IV_BYTES);
    const cryptoKey = await subtle.importKey('raw', key32, { name: 'AES-GCM' }, false, ['encrypt']);
    const ctBuf: ArrayBuffer = await subtle.encrypt(
      { name: 'AES-GCM', iv: iv12, additionalData: WDA1_AAD, tagLength: 128 },
      cryptoKey,
      plainBytes
    );
    const ct = new Uint8Array(ctBuf);
    const out = new Uint8Array(4 + AES_IV_BYTES + ct.length);
    out.set(WD1_BIN_ATT_MAGIC, 0);
    out.set(iv12, 4);
    out.set(ct, 4 + AES_IV_BYTES);
    return out;
  }
  return encryptAttachmentBytesWithFileKey(plainBytes, fileKeyHex);
}

export async function decryptAttachmentBytesFastAsync(
  sealedBytes: Uint8Array,
  fileKeyHex: string
): Promise<Uint8Array | null> {
  const subtle = (globalThis as any).crypto?.subtle;
  if (subtle && typeof subtle.importKey === 'function' && typeof subtle.decrypt === 'function') {
    try {
      const key32 = hexToBytesStrict(fileKeyHex, AES_KEY_BYTES);
      if (!key32) return null;
      if (!(sealedBytes instanceof Uint8Array) || sealedBytes.length < 4 + AES_IV_BYTES + AES_TAG_BYTES) {
        return null;
      }
      if (
        sealedBytes[0] !== 0x57 ||
        sealedBytes[1] !== 0x44 ||
        sealedBytes[2] !== 0x41 ||
        sealedBytes[3] !== 0x31
      ) {
        return null;
      }
      const iv12 = sealedBytes.subarray(4, 4 + AES_IV_BYTES);
      const ct = sealedBytes.subarray(4 + AES_IV_BYTES);
      const cryptoKey = await subtle.importKey('raw', key32, { name: 'AES-GCM' }, false, ['decrypt']);
      const plainBuf: ArrayBuffer = await subtle.decrypt(
        { name: 'AES-GCM', iv: iv12, additionalData: WDA1_AAD, tagLength: 128 },
        cryptoKey,
        ct
      );
      return new Uint8Array(plainBuf);
    } catch {
      return null;
    }
  }
  return decryptAttachmentBytesWithFileKey(sealedBytes, fileKeyHex);
}

/* ========================================================================== */
/* ROOT-ANCHORED SIGNED ADMIN ROSTER (Section 7.5)                            */
/* ========================================================================== */

export interface SignedAdminRecord {
  blind_id: string;
  enterprise_blind_id: string;
  role: 'founder' | 'global_admin' | 'admin' | string;
  pub_key: string;
  signed_by_blind_id?: string | null;
  signed_by_pub_key?: string | null;
  authority_sig?: string | null;
  signed_at?: number | null;
}

export function buildAdminAuthorityCanonicalString(params: {
  blindId: string;
  publicKeyHex: string;
  role: string;
  enterpriseBlindId: string;
  signedAt: number;
}): string {
  return [
    'whitedesk-admin-cert-v1',
    params.blindId.trim().toLowerCase(),
    params.publicKeyHex.trim().toLowerCase(),
    params.role.trim().toLowerCase(),
    params.enterpriseBlindId.trim().toLowerCase(),
    String(params.signedAt),
  ].join('\n');
}

export function signAdminAuthorityCert(params: {
  targetBlindId: string;
  targetPublicKeyHex: string;
  role: string;
  enterpriseBlindId: string;
  signedAt?: number;
  signerPrivateKeyHex: string;
}): {
  authority_sig: string;
  signed_by_pub_key: string;
  signed_by_blind_id: string;
  signed_at: number;
} {
  const priv = hexToBytesStrict(params.signerPrivateKeyHex, P256_PRIV_BYTES);
  if (!priv) throw new Error('ERR_INVALID_SIGNER_PRIVKEY');
  if (computeBlindIdFromPublicKey(params.targetPublicKeyHex) !== params.targetBlindId.toLowerCase()) {
    throw new Error('ERR_ADMIN_CERT_KEY_MISMATCH');
  }
  const signerPub = bytesToHex(p256.getPublicKey(priv, true)).toLowerCase();
  const signerBlind =
    signerPub === WDRUN_ROOT_SIGN_PUBKEY.toLowerCase()
      ? 'wdrun_root'
      : computeBlindIdFromPublicKey(signerPub);
  const signedAt = params.signedAt ?? Date.now();
  const canonical = buildAdminAuthorityCanonicalString({
    blindId: params.targetBlindId,
    publicKeyHex: params.targetPublicKeyHex,
    role: params.role,
    enterpriseBlindId: params.enterpriseBlindId,
    signedAt,
  });
  const sig = signUtf8WithP256(canonical, params.signerPrivateKeyHex);
  return {
    authority_sig: sig,
    signed_by_pub_key: signerPub,
    signed_by_blind_id: signerBlind,
    signed_at: signedAt,
  };
}

/**
 * Verifies an admin's public key and authority certificate against the root trust chain:
 * - Self-created enterprise `global_admin` may be signed by Root, Founder, OR self-signed if matching `enterprise.org_pub`.
 * - `founder` MUST be signed by `WDRUN_ROOT_SIGN_PUBKEY`.
 * - `global_admin` MUST be signed by verified `founder` OR `WDRUN_ROOT_SIGN_PUBKEY` (or self-genesis `org_pub`).
 * - `admin` MUST be signed by verified `global_admin` of the same enterprise, verified `founder`, or `WDRUN_ROOT_SIGN_PUBKEY`.
 */
export function verifyAdminRosterTrustChain(
  roster: SignedAdminRecord[],
  options?: {
    rootSignPubKeyHex?: string;
    enterpriseSelfGenesisPubKeyHex?: string | null;
  }
): Map<string, SignedAdminRecord> {
  const rootPub = (options?.rootSignPubKeyHex || WDRUN_ROOT_SIGN_PUBKEY).trim().toLowerCase();
  const selfGenesisPub = (options?.enterpriseSelfGenesisPubKeyHex || '').trim().toLowerCase();
  const verified = new Map<string, SignedAdminRecord>();

  const checkCert = (rec: SignedAdminRecord, signerPubHex: string): boolean => {
    if (!rec.pub_key || !rec.authority_sig || !rec.signed_at) return false;
    if (!isValidP256PublicKey(rec.pub_key)) return false;
    if (computeBlindIdFromPublicKey(rec.pub_key) !== rec.blind_id.toLowerCase()) return false;
    const canonical = buildAdminAuthorityCanonicalString({
      blindId: rec.blind_id,
      publicKeyHex: rec.pub_key,
      role: rec.role,
      enterpriseBlindId: rec.enterprise_blind_id,
      signedAt: Number(rec.signed_at),
    });
    return verifyUtf8WithP256(canonical, rec.authority_sig, signerPubHex);
  };

  // Pass 1: Founders signed by Root
  let verifiedFounderPub: string | null = null;
  for (const rec of roster) {
    if (rec.role === 'founder' && checkCert(rec, rootPub)) {
      verified.set(rec.blind_id.toLowerCase(), rec);
      verifiedFounderPub = rec.pub_key.toLowerCase();
    }
  }

  // Pass 2: Global Admins signed by Root, verified Founder, or verified self-service genesis key
  const verifiedGaByEnt = new Map<string, string>();
  for (const rec of roster) {
    if (rec.role !== 'global_admin') continue;
    const entKey = rec.enterprise_blind_id.toLowerCase();
    const okRoot = checkCert(rec, rootPub);
    const okFounder = verifiedFounderPub ? checkCert(rec, verifiedFounderPub) : false;
    const okFounderInline =
      !okFounder &&
      rec.signed_by_pub_key &&
      roster.some(
        (f) =>
          f.role === 'founder' &&
          f.pub_key?.toLowerCase() === rec.signed_by_pub_key?.toLowerCase() &&
          checkCert(f, rootPub)
      ) &&
      checkCert(rec, rec.signed_by_pub_key);
    const okSelfGenesis =
      selfGenesisPub &&
      rec.pub_key?.toLowerCase() === selfGenesisPub &&
      checkCert(rec, selfGenesisPub);

    if (okRoot || okFounder || okFounderInline || okSelfGenesis) {
      verified.set(rec.blind_id.toLowerCase(), rec);
      verifiedGaByEnt.set(entKey, rec.pub_key.toLowerCase());
    }
  }

  // Pass 3: Enterprise Admins signed by Root, verified Founder, or their enterprise's verified Global Admin
  for (const rec of roster) {
    if (rec.role === 'founder' || rec.role === 'global_admin') continue;
    const entKey = rec.enterprise_blind_id.toLowerCase();
    const gaPub = verifiedGaByEnt.get(entKey);
    const okRoot = checkCert(rec, rootPub);
    const okFounder = verifiedFounderPub ? checkCert(rec, verifiedFounderPub) : false;
    const okGa = gaPub ? checkCert(rec, gaPub) : false;
    if (okRoot || okFounder || okGa) {
      verified.set(rec.blind_id.toLowerCase(), rec);
    }
  }

  return verified;
}

/* ========================================================================== */
/* SIGNED REMOTE DESKTOP COMMANDS (K4 — Section 4.3.8)                        */
/* ========================================================================== */

export interface SignedRemoteDesktopPacket {
  type: string;
  ticketId: string;
  sessionId: string;
  senderBlindId: string;
  senderPubKey: string;
  seq: number;
  timestamp: number;
  action?: string;
  x?: number;
  y?: number;
  endX?: number;
  endY?: number;
  durationMs?: number;
  text?: string;
  key?: string;
  sdp?: string;
  adminAlias?: string;
  sig: string;
}

export function buildCanonicalRdPacketString(
  pkt: Omit<SignedRemoteDesktopPacket, 'sig'>
): string {
  return [
    'whitedesk-rd-v1',
    pkt.type || '',
    String(pkt.ticketId || '').trim().toLowerCase(),
    String(pkt.sessionId || '').trim(),
    String(pkt.senderBlindId || '').trim().toLowerCase(),
    String(pkt.senderPubKey || '').trim().toLowerCase(),
    String(pkt.seq ?? 0),
    String(pkt.timestamp ?? 0),
    pkt.action || '',
    pkt.x !== undefined ? Number(pkt.x).toFixed(5) : '',
    pkt.y !== undefined ? Number(pkt.y).toFixed(5) : '',
    pkt.endX !== undefined ? Number(pkt.endX).toFixed(5) : '',
    pkt.endY !== undefined ? Number(pkt.endY).toFixed(5) : '',
    pkt.durationMs !== undefined ? String(pkt.durationMs) : '',
    pkt.text !== undefined ? sha256Hex(String(pkt.text)) : '',
    pkt.key !== undefined ? String(pkt.key) : '',
    pkt.sdp !== undefined ? sha256Hex(String(pkt.sdp)) : '',
  ].join('\n');
}

export function signRemoteDesktopPacket(
  unsigned: Omit<SignedRemoteDesktopPacket, 'sig' | 'senderBlindId' | 'senderPubKey'>,
  privateKeyHex: string
): SignedRemoteDesktopPacket {
  const priv = hexToBytesStrict(privateKeyHex, P256_PRIV_BYTES);
  if (!priv) throw new Error('ERR_RD_INVALID_PRIVKEY');
  const senderPubKey = bytesToHex(p256.getPublicKey(priv, true)).toLowerCase();
  const senderBlindId = computeBlindIdFromPublicKey(senderPubKey);
  const fullUnsigned: Omit<SignedRemoteDesktopPacket, 'sig'> = {
    ...unsigned,
    senderBlindId,
    senderPubKey,
  };
  const sig = signUtf8WithP256(buildCanonicalRdPacketString(fullUnsigned), privateKeyHex);
  return { ...fullUnsigned, sig };
}

export function verifyRemoteDesktopPacket(
  pkt: any,
  expectedTicketId: string,
  authorizedAdminBlindId: string,
  expectedAdminPubKey?: string | null,
  lastSeq: number = -1
): pkt is SignedRemoteDesktopPacket {
  try {
    if (!pkt || typeof pkt !== 'object' || !pkt.sig || !pkt.senderPubKey || !pkt.senderBlindId) {
      return false;
    }
    const cleanExpectedTicket = String(expectedTicketId || '').replace(/^#/, '').trim().toLowerCase();
    const cleanPktTicket = String(pkt.ticketId || '').replace(/^#/, '').trim().toLowerCase();
    if (!cleanExpectedTicket || cleanPktTicket !== cleanExpectedTicket) return false;

    if (!isValidP256PublicKey(pkt.senderPubKey)) return false;
    const derivedBlind = computeBlindIdFromPublicKey(pkt.senderPubKey);
    if (derivedBlind !== String(pkt.senderBlindId).toLowerCase()) return false;
    if (!authorizedAdminBlindId || derivedBlind !== authorizedAdminBlindId.trim().toLowerCase()) {
      return false;
    }
    if (expectedAdminPubKey && isValidP256PublicKey(expectedAdminPubKey)) {
      if (pkt.senderPubKey.toLowerCase() !== expectedAdminPubKey.toLowerCase()) return false;
    }

    const now = Date.now();
    const ts = Number(pkt.timestamp || 0);
    if (!ts || Math.abs(now - ts) > 120_000) return false;
    const seq = Number(pkt.seq ?? -1);
    if (!Number.isFinite(seq) || seq <= lastSeq) return false;

    const { sig, ...unsigned } = pkt;
    return verifyUtf8WithP256(buildCanonicalRdPacketString(unsigned), sig, pkt.senderPubKey);
  } catch {
    return false;
  }
}
