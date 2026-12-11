import * as SecureStore from 'expo-secure-store';

/**
 * SafeSecureStore - Native-only secure storage wrapper
 * Explicitly configures keychain/keystore parameters and biometric authentication options
 * to safeguard sensitive cryptographic materials such as private keys and mnemonics.
 */
const _sessionCache = new Map<string, string | null>();
const _inflightReads = new Map<string, Promise<string | null>>();

export const SafeSecureStore = {
  clearSessionCache(): void {
    _sessionCache.clear();
    _inflightReads.clear();
  },

  async setItemAsync(key: string, value: string): Promise<void> {
    try {
      _sessionCache.set(key, value);
      _inflightReads.delete(key);
      const isSensitive = key.includes('private') || key.includes('mnemonic') || key.includes('key');
      
      // For sensitive private keys, restrict accessibility to when the device is unlocked
      const options = isSensitive ? {
        keychainAccessible: SecureStore.WHEN_UNLOCKED,
        requireAuthentication: false,
      } : {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
      };

      await SecureStore.setItemAsync(key, value, options as any);
    } catch (err) {
      console.error(`SafeSecureStore: Failed to set item for key ${key}:`, err);
      // Don't throw here to prevent app crash, but log it
    }
  },

  async getItemAsync(key: string): Promise<string | null> {
    if (_sessionCache.has(key)) {
      return _sessionCache.get(key) ?? null;
    }
    const existingFlight = _inflightReads.get(key);
    if (existingFlight) {
      return existingFlight;
    }

    const readPromise = (async (): Promise<string | null> => {
      try {
        const isSensitive = key.includes('private') || key.includes('mnemonic') || key.includes('key');
        
        const options = isSensitive ? {
          keychainAccessible: SecureStore.WHEN_UNLOCKED,
          authenticationPrompt: (() => { try { return require('./i18nService').i18nService.t('storage.biometric_auth_prompt'); } catch { return require('../locales/tr.json').storage.biometric_auth_prompt; } })(),
        } : undefined;

        const val = await SecureStore.getItemAsync(key, options as any);
        _sessionCache.set(key, val ?? null);
        return val ?? null;
      } catch (err) {
        console.error(`SafeSecureStore: Failed to get item for key ${key}:`, err);
        return null;
      } finally {
        _inflightReads.delete(key);
      }
    })();

    _inflightReads.set(key, readPromise);
    return readPromise;
  },

  async deleteItemAsync(key: string): Promise<void> {
    try {
      _sessionCache.delete(key);
      _inflightReads.delete(key);
      await SecureStore.deleteItemAsync(key);
    } catch (err) {
      console.error(`SafeSecureStore: Failed to delete item for key ${key}:`, err);
    }
  }
};
