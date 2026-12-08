import { Platform, NativeModules } from 'react-native';
import { SafeSecureStore } from './storageService';
import * as Crypto from 'expo-crypto';
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  utf8ToBytes,
  bytesToHex,
  hexToBytes,
  concatBytes,
} from '@noble/ciphers/utils.js';
import { generateMnemonic, entropyToMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  WhiteDeskCrypto,
  registerSecureRandomProvider,
  computeBlindIdFromPublicKey,
  isValidP256PublicKey,
  isValidP256PrivateKey,
  createSignedRequestHeaders,
  SignedRequestHeaders,
} from '../whitedesk-sdk';

export { WhiteDeskCrypto };

// Register Expo CSPRNG for all @noble / WD1 operations on Hermes & React Native
registerSecureRandomProvider((length: number) => {
  try {
    return Crypto.getRandomBytes(length);
  } catch {
    const out = new Uint8Array(length);
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(out);
      return out;
    }
    throw new Error('ERR_EXPO_CSPRNG_FAILED');
  }
});

const SECURE_STORE_KEYS = {
  MNEMONIC: 'inwhite_mnemonic',
  WHITE_ID: 'inwhite_id',
  OWN_WHITE_ID: 'whitedesk_own_white_id',
  IS_REGISTERED: 'inwhite_is_registered',
  PRIVATE_KEY: 'inwhite_private_key',
  PUBLIC_KEY: 'inwhite_public_key',
};

export interface CryptoIdentity {
  mnemonic: string;
  whiteId: string;
}

let _cachedIdentity: {
  privateKeyHex: string;
  publicKeyHex: string;
  blindId: string;
} | null = null;
let _identityInitPromise: Promise<{
  privateKeyHex: string;
  publicKeyHex: string;
  blindId: string;
}> | null = null;
let _lastNativeSealedPubKey: string | null = null;

function toHex(bytes: Uint8Array): string {
  return bytesToHex(bytes);
}

function fromHex(hex: string): Uint8Array {
  return hexToBytes(hex.replace(/^0x/i, ''));
}

export function deriveKeyPairFromMnemonic(mnemonic: string): {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
} {
  const seed = mnemonicToSeedSync(mnemonic.trim().toLowerCase());
  const privateKey = p256.utils.randomSecretKey(seed.subarray(0, 48));
  const publicKey = p256.getPublicKey(privateKey, true);
  return { privateKey, publicKey };
}

function blindIdFromPublicKey(publicKey: Uint8Array): string {
  const pubHex = toHex(publicKey).trim().toLowerCase();
  return computeBlindIdFromPublicKey(pubHex);
}

function syncNativeAndroidIdentityKey(privateKeyHex: string, publicKeyHex: string, blindId: string): void {
  if (Platform.OS !== 'android') return;
  if (_lastNativeSealedPubKey === publicKeyHex) return;
  try {
    const mod = NativeModules.VaultPackModule;
    if (mod && typeof mod.sealIdentityKey === 'function') {
      void Promise.resolve(mod.sealIdentityKey(privateKeyHex, publicKeyHex, blindId))
        .then(() => {
          _lastNativeSealedPubKey = publicKeyHex;
        })
        .catch(() => {});
    }
  } catch {}
}

export const CryptoService = {
  /* ------------------------------------------------------------------ */
  /* Identity / 12-word BIP-39 Mnemonic                                  */
  /* ------------------------------------------------------------------ */

  generateMnemonic(): string {
    try {
      const entropy = Crypto.getRandomBytes(16);
      return entropyToMnemonic(entropy, wordlist);
    } catch {
      return generateMnemonic(wordlist, 128);
    }
  },

  validateMnemonic(mnemonic: string): boolean {
    try {
      return validateMnemonic(mnemonic.trim().toLowerCase(), wordlist);
    } catch {
      return false;
    }
  },

  async deriveWhiteId(mnemonic: string): Promise<string> {
    const { publicKey } = deriveKeyPairFromMnemonic(mnemonic);
    return blindIdFromPublicKey(publicKey);
  },

  derivePublicKeyHexFromMnemonic(mnemonic: string): string {
    const { publicKey } = deriveKeyPairFromMnemonic(mnemonic);
    return toHex(publicKey).toLowerCase();
  },

  async saveIdentity(identity: CryptoIdentity): Promise<void> {
    const cleanMnemonic = identity.mnemonic.trim().toLowerCase();
    const { privateKey, publicKey } = deriveKeyPairFromMnemonic(cleanMnemonic);
    const privateKeyHex = toHex(privateKey).toLowerCase();
    const publicKeyHex = toHex(publicKey).toLowerCase();
    const blindId = blindIdFromPublicKey(publicKey);

    _cachedIdentity = { privateKeyHex, publicKeyHex, blindId };
    await Promise.all([
      SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.MNEMONIC, cleanMnemonic),
      SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.PRIVATE_KEY, privateKeyHex),
      SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.PUBLIC_KEY, publicKeyHex),
      SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.WHITE_ID, blindId),
      SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.OWN_WHITE_ID, blindId),
      SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.IS_REGISTERED, 'true'),
    ]);
    syncNativeAndroidIdentityKey(privateKeyHex, publicKeyHex, blindId);
  },

  async checkRegistrationStatus(): Promise<boolean> {
    const status = await SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.IS_REGISTERED);
    return status === 'true';
  },

  /**
   * Ensures this device possesses a genuine mnemonic-derived P-256 keypair and matching `blind_id`.
   * If a legacy code-derived keypair exists without a mnemonic, or if stored `blind_id` does not
   * match `computeBlindIdFromPublicKey(publicKeyHex)`, re-establishes a valid mnemonic identity.
   */
  async ensureDeviceIdentity(): Promise<{
    privateKeyHex: string;
    publicKeyHex: string;
    blindId: string;
  }> {
    if (_cachedIdentity) {
      syncNativeAndroidIdentityKey(
        _cachedIdentity.privateKeyHex,
        _cachedIdentity.publicKeyHex,
        _cachedIdentity.blindId
      );
      return _cachedIdentity;
    }
    if (_identityInitPromise) return _identityInitPromise;

    _identityInitPromise = (async () => {
      try {
        const [storedPriv, storedPub, storedMnemonic, storedWhiteId, storedOwnId] =
          await Promise.all([
            SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.PRIVATE_KEY),
            SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.PUBLIC_KEY),
            SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.MNEMONIC),
            SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.WHITE_ID),
            SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.OWN_WHITE_ID),
          ]);

        // Case 1: Stored mnemonic exists — deterministically derive & verify keypair
        if (storedMnemonic && this.validateMnemonic(storedMnemonic)) {
          const { privateKey, publicKey } = deriveKeyPairFromMnemonic(storedMnemonic);
          const privateKeyHex = toHex(privateKey).toLowerCase();
          const publicKeyHex = toHex(publicKey).toLowerCase();
          const blindId = computeBlindIdFromPublicKey(publicKeyHex);

          if (
            storedPriv !== privateKeyHex ||
            storedPub !== publicKeyHex ||
            storedWhiteId !== blindId ||
            storedOwnId !== blindId
          ) {
            await Promise.all([
              SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.PRIVATE_KEY, privateKeyHex),
              SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.PUBLIC_KEY, publicKeyHex),
              SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.WHITE_ID, blindId),
              SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.OWN_WHITE_ID, blindId),
            ]);
          }
          _cachedIdentity = { privateKeyHex, publicKeyHex, blindId };
          syncNativeAndroidIdentityKey(privateKeyHex, publicKeyHex, blindId);
          return _cachedIdentity;
        }

        // Case 2: No mnemonic stored yet (fresh install or legacy access-key session -> generate fresh 12-word mnemonic)
        const freshMnemonic = this.generateMnemonic();
        const { privateKey, publicKey } = deriveKeyPairFromMnemonic(freshMnemonic);
        const privateKeyHex = toHex(privateKey).toLowerCase();
        const publicKeyHex = toHex(publicKey).toLowerCase();
        const blindId = computeBlindIdFromPublicKey(publicKeyHex);

        await Promise.all([
          SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.MNEMONIC, freshMnemonic),
          SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.PRIVATE_KEY, privateKeyHex),
          SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.PUBLIC_KEY, publicKeyHex),
          SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.WHITE_ID, blindId),
          SafeSecureStore.setItemAsync(SECURE_STORE_KEYS.OWN_WHITE_ID, blindId),
        ]);

        _cachedIdentity = { privateKeyHex, publicKeyHex, blindId };
        syncNativeAndroidIdentityKey(privateKeyHex, publicKeyHex, blindId);
        return _cachedIdentity;
      } finally {
        _identityInitPromise = null;
      }
    })();

    return _identityInitPromise;
  },

  async getWhiteId(): Promise<string | null> {
    if (_cachedIdentity) return _cachedIdentity.blindId;
    const [storedMnemonic, storedPub] = await Promise.all([
      SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.MNEMONIC),
      SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.PUBLIC_KEY),
    ]);
    if (!storedMnemonic && (!storedPub || !isValidP256PublicKey(storedPub))) {
      return null;
    }
    const id = await this.ensureDeviceIdentity();
    return id.blindId;
  },

  async getPrivateKeyHex(): Promise<string> {
    const id = await this.ensureDeviceIdentity();
    return id.privateKeyHex;
  },

  async getPublicKeyHex(): Promise<string> {
    const id = await this.ensureDeviceIdentity();
    return id.publicKeyHex;
  },

  async getMnemonic(): Promise<string | null> {
    return await SafeSecureStore.getItemAsync(SECURE_STORE_KEYS.MNEMONIC);
  },

  async ensureKeyPair(): Promise<{ publicKeyHex: string }> {
    const id = await this.ensureDeviceIdentity();
    return { publicKeyHex: id.publicKeyHex };
  },

  async clearAllData(): Promise<void> {
    _cachedIdentity = null;
    _lastNativeSealedPubKey = null;
    await Promise.all([
      SafeSecureStore.deleteItemAsync(SECURE_STORE_KEYS.MNEMONIC),
      SafeSecureStore.deleteItemAsync(SECURE_STORE_KEYS.WHITE_ID),
      SafeSecureStore.deleteItemAsync(SECURE_STORE_KEYS.OWN_WHITE_ID),
      SafeSecureStore.deleteItemAsync(SECURE_STORE_KEYS.IS_REGISTERED),
      SafeSecureStore.deleteItemAsync(SECURE_STORE_KEYS.PRIVATE_KEY),
      SafeSecureStore.deleteItemAsync(SECURE_STORE_KEYS.PUBLIC_KEY),
      SafeSecureStore.deleteItemAsync('user_avatar'),
    ]);
  },

  /* ------------------------------------------------------------------ */
  /* Signed HTTP Request Helper (`whitedesk-auth-v1` — Section 7.2)      */
  /* ------------------------------------------------------------------ */

  async buildSignedHeaders(
    method: string,
    urlOrPath: string,
    body?: string | Uint8Array | null
  ): Promise<SignedRequestHeaders> {
    const id = await this.ensureDeviceIdentity();
    return createSignedRequestHeaders({
      method,
      urlOrPath,
      body,
      privateKeyHex: id.privateKeyHex,
      publicKeyHex: id.publicKeyHex,
    });
  },

  /* ------------------------------------------------------------------ */
  /* Merkle Root & Digital Signatures (Proof of Integrity)              */
  /* ------------------------------------------------------------------ */

  calculateMerkleRoot(hashes: string[]): string {
    if (!hashes || hashes.length === 0) {
      return toHex(sha256(utf8ToBytes('empty_ticket')));
    }
    let currentLevel = hashes.map((h) => fromHex(h.replace(/^0x/i, '')));

    while (currentLevel.length > 1) {
      const nextLevel: Uint8Array[] = [];
      for (let i = 0; i < currentLevel.length; i += 2) {
        if (i + 1 < currentLevel.length) {
          nextLevel.push(sha256(concatBytes(currentLevel[i], currentLevel[i + 1])));
        } else {
          nextLevel.push(sha256(concatBytes(currentLevel[i], currentLevel[i])));
        }
      }
      currentLevel = nextLevel;
    }
    return toHex(currentLevel[0]);
  },

  async signData(data: string): Promise<string> {
    const id = await this.ensureDeviceIdentity();
    if (!isValidP256PrivateKey(id.privateKeyHex)) {
      throw new Error('ERR_INVALID_P256_PRIVATE_KEY');
    }
    const priv = fromHex(id.privateKeyHex);
    const msgHash = sha256(utf8ToBytes(data));
    const sig = p256.sign(msgHash, priv, { prehash: false } as any);
    if (sig instanceof Uint8Array) return toHex(sig);
    if (typeof (sig as any).toCompactHex === 'function') return (sig as any).toCompactHex();
    return toHex(sig as unknown as Uint8Array);
  },

  verifySignature(data: string, sigHex: string, publicKeyHex: string): boolean {
    try {
      if (!isValidP256PublicKey(publicKeyHex)) return false;
      const msgHash = sha256(utf8ToBytes(data));
      const sigBytes = fromHex(sigHex);
      const pubBytes = fromHex(publicKeyHex);
      return p256.verify(sigBytes, msgHash, pubBytes, { prehash: false } as any) === true;
    } catch {
      return false;
    }
  },

  async generateProofOfIntegrityReceipt(params: {
    ticketId: string;
    tenantBlindId: string;
    clientBlindId: string;
    messageHashes: string[];
    adminSig?: string;
  }): Promise<{ receiptJson: string; receiptObject: any }> {
    const merkleRoot = this.calculateMerkleRoot(params.messageHashes);
    const resolvedAt = new Date().toISOString();
    const clientSig = await this.signData(merkleRoot);
    const receiptId = `rec_${params.ticketId.substring(0, 8)}_${Date.now().toString(36)}`;

    const receiptObject = {
      receiptId,
      ticketId: params.ticketId,
      tenantBlindId: params.tenantBlindId,
      clientBlindId: params.clientBlindId,
      resolvedAt,
      merkleRoot,
      signatures: {
        adminSig: params.adminSig || clientSig,
        clientSig,
      },
    };

    return {
      receiptJson: JSON.stringify(receiptObject, null, 2),
      receiptObject,
    };
  },

  async destroyTicketSessionKey(ticketId: string): Promise<void> {
    try {
      await SafeSecureStore.deleteItemAsync(`ticket_session_key_${ticketId}`);
      await SafeSecureStore.deleteItemAsync(`ticket_chat_key_${ticketId}`);
    } catch (e) {
      console.warn('[CryptoService] destroyTicketSessionKey error:', e);
    }
  },
};
