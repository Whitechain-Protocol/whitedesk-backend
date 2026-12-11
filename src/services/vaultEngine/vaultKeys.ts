// @ts-ignore
import CryptoJS from 'crypto-js';
import * as Crypto from 'expo-crypto';
import { Platform, NativeModules } from 'react-native';
import { gcm } from '@noble/ciphers/aes.js';
import { managedNonce, utf8ToBytes, bytesToUtf8, bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { SafeSecureStore } from '../storageService';

export type VaultDomain = 'whitedesk-config' | 'whitedesk-desk';

export const VAULT_MASTER_KEY_ALIAS = 'whitedesk_keystore_master_aes_key';
export const VAULT_HKDF_SALT = 'WhiteDesk_ZeroKnowledge_Salt_2026_Secure';
export const VAULT_V3_PREFIX = 'WDV3_GCM:';
export const VAULT_V2_PREFIX = 'WDV2_GCM:';

// Polyfill CryptoJS SecureRandom for legacy migration reads on Hermes
try {
  CryptoJS.lib.WordArray.random = function (nBytes: number) {
    try {
      const bytes = Crypto.getRandomBytes(nBytes);
      const words: number[] = [];
      for (let i = 0; i < nBytes; i += 4) {
        words.push(
          ((bytes[i] || 0) << 24) |
          ((bytes[i + 1] || 0) << 16) |
          ((bytes[i + 2] || 0) << 8) |
          ((bytes[i + 3] || 0) << 0)
        );
      }
      return CryptoJS.lib.WordArray.create(words, nBytes);
    } catch {
      const words: number[] = [];
      for (let i = 0; i < nBytes; i += 4) {
        words.push((Math.random() * 0x100000000) >>> 0);
      }
      return CryptoJS.lib.WordArray.create(words, nBytes);
    }
  };
} catch {}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(256).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const len = bytes.length;
  const parts: string[] = [];
  const chunkSize = 24576; // Multiple of 3
  for (let start = 0; start < len; start += chunkSize) {
    const end = Math.min(start + chunkSize, len);
    let chunk = '';
    for (let i = start; i < end; i += 3) {
      const b0 = bytes[i];
      const hasB1 = i + 1 < len;
      const hasB2 = i + 2 < len;
      const b1 = hasB1 ? bytes[i + 1] : 0;
      const b2 = hasB2 ? bytes[i + 2] : 0;
      const triple = (b0 << 16) | (b1 << 8) | b2;
      chunk += B64_ALPHABET[(triple >> 18) & 0x3f];
      chunk += B64_ALPHABET[(triple >> 12) & 0x3f];
      chunk += hasB1 ? B64_ALPHABET[(triple >> 6) & 0x3f] : '=';
      chunk += hasB2 ? B64_ALPHABET[triple & 0x3f] : '=';
    }
    parts.push(chunk);
  }
  return parts.join('');
}

export function base64ToBytes(rawBase64: string): Uint8Array {
  const stripped = rawBase64.replace(/^data:[^;]+;base64,/, '');
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(stripped, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  // Count valid base64 chars ignoring whitespace
  let validLen = 0;
  let padCount = 0;
  for (let i = 0; i < stripped.length; i++) {
    const code = stripped.charCodeAt(i);
    if (code === 61) {
      padCount++;
    } else if (code < 256 && B64_LOOKUP[code] >= 0) {
      validLen++;
    }
  }
  const totalQuadChars = validLen + padCount;
  if (totalQuadChars === 0) return new Uint8Array(0);
  const outLen = Math.floor((validLen * 3) / 4);
  const out = new Uint8Array(outLen);

  let q0 = 0;
  let q1 = 0;
  let q2 = 0;
  let q3 = 0;
  let qPos = 0;
  let outIdx = 0;

  for (let i = 0; i < stripped.length; i++) {
    const code = stripped.charCodeAt(i);
    let val = -1;
    if (code === 61) {
      val = -2; // '=' padding
    } else if (code < 256) {
      val = B64_LOOKUP[code];
    }
    if (val === -1) continue;

    if (qPos === 0) q0 = val >= 0 ? val : 0;
    else if (qPos === 1) q1 = val >= 0 ? val : 0;
    else if (qPos === 2) q2 = val;
    else q3 = val;

    qPos++;
    if (qPos === 4) {
      if (outIdx < outLen) out[outIdx++] = (q0 << 2) | (q1 >> 4);
      if (q2 >= 0 && outIdx < outLen) out[outIdx++] = ((q1 & 0x0f) << 4) | (q2 >> 2);
      if (q3 >= 0 && outIdx < outLen) out[outIdx++] = ((q2 & 0x03) << 6) | q3;
      qPos = 0;
    }
  }
  if (qPos === 2 && outIdx < outLen) {
    out[outIdx++] = (q0 << 2) | (q1 >> 4);
  } else if (qPos === 3) {
    if (outIdx < outLen) out[outIdx++] = (q0 << 2) | (q1 >> 4);
    if (q2 >= 0 && outIdx < outLen) out[outIdx++] = ((q1 & 0x0f) << 4) | (q2 >> 2);
  }

  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

class VaultKeyManager {
  private rawMasterKey: string | null = null;
  private configKeyBytes: Uint8Array | null = null;
  private deskKeyBytes: Uint8Array | null = null;
  private configCipher: ReturnType<ReturnType<typeof managedNonce>> | null = null;
  private deskCipher: ReturnType<ReturnType<typeof managedNonce>> | null = null;
  private legacyV2Cipher: ReturnType<ReturnType<typeof managedNonce>> | null = null;
  private initPromise: Promise<void> | null = null;
  private lastSealedPrivileged: boolean | null = null;

  async ensureInitialized(): Promise<void> {
    if (this.configKeyBytes && this.deskKeyBytes && this.rawMasterKey) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        let master = await SafeSecureStore.getItemAsync(VAULT_MASTER_KEY_ALIAS);
        if (!master) {
          try {
            const randBytes = await Crypto.getRandomBytesAsync(32);
            master = Array.from(randBytes)
              .map(b => b.toString(16).padStart(2, '0'))
              .join('');
          } catch {
            master = Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
          }
          await SafeSecureStore.setItemAsync(VAULT_MASTER_KEY_ALIAS, master);
        }
        const resolvedMaster = master || 'whitedesk_vault_key_fixed_256';
        this.rawMasterKey = resolvedMaster;

        const ikm = utf8ToBytes(resolvedMaster);
        const salt = utf8ToBytes(VAULT_HKDF_SALT);
        this.configKeyBytes = hkdf(sha256, ikm, salt, utf8ToBytes('whitedesk-config'), 32);
        this.deskKeyBytes = hkdf(sha256, ikm, salt, utf8ToBytes('whitedesk-desk'), 32);
        this.configCipher = managedNonce(gcm)(this.configKeyBytes);
        this.deskCipher = managedNonce(gcm)(this.deskKeyBytes);
        this.legacyV2Cipher = managedNonce(gcm)(sha256(ikm));

        // Non-blocking native AndroidKeyStore wrap (derived keys & ciphers remain cached in RAM for the session)
        void this.syncNativeAndroidDeskKey(false);
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  async syncNativeAndroidDeskKey(isPrivilegedMonitor: boolean = false): Promise<void> {
    if (Platform.OS !== 'android') return;
    await this.ensureInitialized();
    if (!this.deskKeyBytes) return;
    if (this.lastSealedPrivileged === isPrivilegedMonitor) return;
    try {
      const mod = NativeModules.VaultPackModule;
      if (mod?.sealDeskKey) {
        await mod.sealDeskKey(bytesToHex(this.deskKeyBytes), Boolean(isPrivilegedMonitor));
        this.lastSealedPrivileged = isPrivilegedMonitor;
      }
    } catch (e) {
      console.warn('[VaultKeyManager] Failed to seal desk key to native keystore:', e);
    }
  }

  getMasterKeySync(): string | null {
    return this.rawMasterKey;
  }

  async getMasterKey(): Promise<string> {
    await this.ensureInitialized();
    return this.rawMasterKey!;
  }

  async getDomainKey(domain: VaultDomain): Promise<Uint8Array> {
    await this.ensureInitialized();
    return domain === 'whitedesk-config' ? this.configKeyBytes! : this.deskKeyBytes!;
  }

  getDomainKeySync(domain: VaultDomain): Uint8Array {
    if (!this.configKeyBytes || !this.deskKeyBytes) {
      throw new Error('VaultKeyManager not initialized');
    }
    return domain === 'whitedesk-config' ? this.configKeyBytes : this.deskKeyBytes;
  }

  private getDomainCipherSync(domain: VaultDomain): ReturnType<ReturnType<typeof managedNonce>> {
    if (!this.configCipher || !this.deskCipher) {
      const key = this.getDomainKeySync(domain);
      const cipher = managedNonce(gcm)(key);
      if (domain === 'whitedesk-config') this.configCipher = cipher;
      else this.deskCipher = cipher;
      return cipher;
    }
    return domain === 'whitedesk-config' ? this.configCipher : this.deskCipher;
  }

  encryptTextSync(plainText: string, domain: VaultDomain): string {
    const cipher = this.getDomainCipherSync(domain);
    const encrypted = cipher.encrypt(utf8ToBytes(plainText || ''));
    return VAULT_V3_PREFIX + bytesToHex(encrypted);
  }

  decryptTextSync(cipherText: string, domain: VaultDomain): string | null {
    if (!cipherText || typeof cipherText !== 'string') return '';
    const trimmed = cipherText.trim();
    if (!trimmed) return '';

    if (trimmed.startsWith(VAULT_V3_PREFIX)) {
      try {
        const cipher = this.getDomainCipherSync(domain);
        const plainBytes = cipher.decrypt(hexToBytes(trimmed.slice(VAULT_V3_PREFIX.length)));
        return bytesToUtf8(plainBytes);
      } catch {
        return null;
      }
    }

    if (trimmed.startsWith(VAULT_V2_PREFIX) && this.rawMasterKey) {
      try {
        const cipher =
          this.legacyV2Cipher || managedNonce(gcm)(sha256(utf8ToBytes(this.rawMasterKey)));
        this.legacyV2Cipher = cipher;
        const plainBytes = cipher.decrypt(hexToBytes(trimmed.slice(VAULT_V2_PREFIX.length)));
        return bytesToUtf8(plainBytes);
      } catch {
        return null;
      }
    }

    if (this.rawMasterKey) {
      try {
        const dec = CryptoJS.AES.decrypt(trimmed, this.rawMasterKey);
        const utf8 = dec.toString(CryptoJS.enc.Utf8);
        if (utf8) return utf8;
      } catch {}
    }

    return trimmed;
  }

  encryptDeskBytesSync(plainBytes: Uint8Array): Uint8Array {
    const cipher = this.getDomainCipherSync('whitedesk-desk');
    return cipher.encrypt(plainBytes);
  }

  decryptDeskBytesSync(cipherBytes: Uint8Array): Uint8Array {
    const cipher = this.getDomainCipherSync('whitedesk-desk');
    return cipher.decrypt(cipherBytes);
  }

  decryptLegacyVaultContent(rawCipher: string, masterKey: string): string | null {
    const trimmed = (rawCipher || '').trim();
    if (!trimmed) return null;
    try {
      if (trimmed.startsWith(VAULT_V2_PREFIX)) {
        const keyBytes = sha256(utf8ToBytes(masterKey));
        const cipher = managedNonce(gcm)(keyBytes);
        const decrypted = cipher.decrypt(hexToBytes(trimmed.slice(VAULT_V2_PREFIX.length)));
        return bytesToUtf8(decrypted);
      }
      const decryptedBytes = CryptoJS.AES.decrypt(trimmed, masterKey);
      const decryptedJson = decryptedBytes.toString(CryptoJS.enc.Utf8);
      return decryptedJson || null;
    } catch {
      return null;
    }
  }
}

export const vaultKeyManager = new VaultKeyManager();
