/**
 * WhiteDesk SDK — Cryptographic Engine
 * Sovereign, Zero-Knowledge, NIST P-256 & Blind-ID Core
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes, bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { AdminAllocationPayload } from './types';
import {
  DEFAULT_SYSTEM_SALT,
  WDRUN_ROOT_SIGN_PUBKEY,
  csprngBytes,
  isValidP256PublicKey,
  computeBlindIdFromPublicKey,
  normalizeOrDeriveBlindId,
  generateEphemeralP256KeyPair,
} from './wdEnvelopeCrypto';

export { DEFAULT_SYSTEM_SALT, WDRUN_ROOT_SIGN_PUBKEY };
export * from './wdEnvelopeCrypto';

export const DEFAULT_THEWHITE_PUBKEY = WDRUN_ROOT_SIGN_PUBKEY;

export const WhiteDeskCrypto = {
  /**
   * 1. KÖR KİMLİK (BLIND ID) ÜRETİMİ / NORMALİZASYONU
   * - Geçerli 66-hex sıkıştırılmış P-256 açık anahtar verilirse `blind_<32hex>` türetir.
   * - Zaten geçerli `blind_<32hex>` veya `ent_*` formatındaysa idempotent olarak korur.
   * - Rasgele / uydurma metinlerden sahte `blind_id` üretmez (boş string döner).
   */
  generateBlindId(whiteIdOrPubKey: string, salt: string = DEFAULT_SYSTEM_SALT): string {
    return normalizeOrDeriveBlindId(whiteIdOrPubKey, salt);
  },

  /**
   * Doğrudan doğrulanmış 66-hex P-256 açık anahtardan `blind_id` türetir (geçersizse hata fırlatır).
   */
  deriveBlindIdStrict(publicKeyHex: string, salt: string = DEFAULT_SYSTEM_SALT): string {
    return computeBlindIdFromPublicKey(publicKeyHex, salt);
  },

  isValidPublicKey(publicKeyHex: string): boolean {
    return isValidP256PublicKey(publicKeyHex);
  },

  /**
   * 2. 12 KELİMELİK BIP-39 TOHUMUNDAN ED25519 ANAHTAR ÇİFTİ TÜRETİMİ
   */
  deriveEd25519FromMnemonic(mnemonic: string): { privateKey: Uint8Array; publicKeyHex: string } {
    const seed = mnemonicToSeedSync(mnemonic.trim().toLowerCase());
    const privKey = seed.subarray(0, 32);
    const pubKey = ed25519.getPublicKey(privKey);
    return {
      privateKey: privKey,
      publicKeyHex: bytesToHex(pubKey),
    };
  },

  signAllocation(payload: AdminAllocationPayload, privateKey: Uint8Array): string {
    const canonicalMessage = JSON.stringify(payload, Object.keys(payload).sort());
    const msgBytes = utf8ToBytes(canonicalMessage);
    const signature = ed25519.sign(msgBytes, privateKey);
    return bytesToHex(signature);
  },

  verifyAllocationSignature(
    payload: AdminAllocationPayload,
    signatureHex: string,
    authorityPubKeyHex: string
  ): boolean {
    try {
      const canonicalMessage = JSON.stringify(payload, Object.keys(payload).sort());
      const msgBytes = utf8ToBytes(canonicalMessage);
      const sigBytes = hexToBytes(signatureHex);
      const pubBytes = hexToBytes(authorityPubKeyHex);
      return ed25519.verify(sigBytes, msgBytes, pubBytes);
    } catch {
      return false;
    }
  },

  /**
   * 5. E2EE: BİLET İÇİN GEÇİCİ P-256 ANAHTAR ÇİFTİ ÜRETİMİ
   */
  generateEphemeralKeyPair(): { privateKey: Uint8Array; publicKeyHex: string } {
    const pair = generateEphemeralP256KeyPair();
    return {
      privateKey: hexToBytes(pair.privateKeyHex),
      publicKeyHex: pair.publicKeyHex,
    };
  },

  /**
   * Güvenli CSPRNG Bilet Numarası (`TKT-XXXXXX`)
   */
  generateTicketNo(): string {
    const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const rnd = csprngBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(rnd[i] % chars.length);
    }
    return `TKT-${code}`;
  },

  /**
   * Blind ID maskeleme (KİLİTLİ KURAL 5: `124495...77343`)
   */
  formatBlindId(blindId: string): string {
    if (!blindId) return '';
    const clean = blindId.replace(/^blind_/, '');
    if (clean.length <= 12) return blindId;
    return `${clean.slice(0, 6)}...${clean.slice(9, 14)}`;
  },
};

export function deriveGenesisPrivKey(seedOrSecret?: string | Uint8Array): Uint8Array {
  if (seedOrSecret instanceof Uint8Array) return seedOrSecret.subarray(0, 32);
  if (typeof seedOrSecret === 'string' && seedOrSecret.trim().length > 0) {
    return sha256(utf8ToBytes(seedOrSecret.trim()));
  }
  return sha256(utf8ToBytes(DEFAULT_SYSTEM_SALT));
}
