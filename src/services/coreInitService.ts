/**
 * Deterministic Core Services Initializer (`initCoreServices`)
 * Prevents cold-boot race conditions between CSPRNG, SecureStore/VaultKeyManager,
 * and local SQLite databases (`config.db` & `desk.db`) while guaranteeing
 * bounded timeout fallback so a delayed native bridge never causes a blank screen.
 */

import { vaultKeyManager } from './vaultEngine/vaultKeys';

export interface CoreInitResult {
  ready: boolean;
  keysReady: boolean;
  sqliteReady: boolean;
  localModeOnly: boolean;
  durationMs: number;
  warnings: string[];
}

let _coreInitPromise: Promise<CoreInitResult> | null = null;
let _offlineLocalModeForced = false;

export function isOfflineLocalModeForced(): boolean {
  return _offlineLocalModeForced;
}

export function setOfflineLocalModeForced(forced: boolean): void {
  _offlineLocalModeForced = Boolean(forced);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`CORE_INIT_TIMEOUT:${label}:${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function initCoreServices(options?: {
  forceReinit?: boolean;
  bridgeTimeoutMs?: number;
}): Promise<CoreInitResult> {
  if (_coreInitPromise && !options?.forceReinit) {
    return _coreInitPromise;
  }

  const bridgeTimeoutMs = options?.bridgeTimeoutMs ?? 3500;

  _coreInitPromise = (async (): Promise<CoreInitResult> => {
    const start = Date.now();
    const warnings: string[] = [];
    let keysReady = false;
    let sqliteReady = false;

    // Step 1: Verify CSPRNG availability before any cryptographic key derivation
    try {
      const probe = new Uint8Array(4);
      if (typeof globalThis.crypto?.getRandomValues === 'function') {
        globalThis.crypto.getRandomValues(probe);
      } else {
        warnings.push('CSPRNG_POLYFILL_MISSING');
      }
    } catch (e: any) {
      warnings.push(`CSPRNG_WARN:${e?.message || 'unknown'}`);
    }

    // Step 2: Initialize VaultKeyManager (SecureStore master key + HKDF RAM session keys)
    try {
      await withTimeout(vaultKeyManager.ensureInitialized(), bridgeTimeoutMs, 'vault_keys');
      keysReady = true;
    } catch (e: any) {
      warnings.push(`VAULT_KEYS_WARN:${e?.message || 'unknown'}`);
    }

    // Step 3: Open & migrate local SQLite vaults (`config.db` + `desk.db`) deterministically
    if (keysReady) {
      try {
        const [{ configVaultDb }, { deskVaultDb }] = await Promise.all([
          import('./vaultEngine/configDb'),
          import('./vaultEngine/deskDb'),
        ]);
        await withTimeout(
          Promise.all([configVaultDb.ensureOpen(), deskVaultDb.ensureOpen()]),
          bridgeTimeoutMs,
          'sqlite_open'
        );
        sqliteReady = true;
      } catch (e: any) {
        warnings.push(`SQLITE_OPEN_WARN:${e?.message || 'unknown'}`);
      }
    }

    return {
      ready: keysReady && sqliteReady,
      keysReady,
      sqliteReady,
      localModeOnly: _offlineLocalModeForced,
      durationMs: Math.max(0, Date.now() - start),
      warnings,
    };
  })();

  return _coreInitPromise;
}

export function resetCoreInitForTests(): void {
  _coreInitPromise = null;
  _offlineLocalModeForced = false;
}
