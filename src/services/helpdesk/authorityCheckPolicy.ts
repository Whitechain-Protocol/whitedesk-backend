import { NativeModules } from 'react-native';
import { SafeSecureStore } from '../storageService';

/**
 * When the phone asks the server for its role: once in 24 hours, or after a silent push said it changed.
 * In between the locally stored role decides what is shown. The server still checks authority on every request.
 */
export const AUTHORITY_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const CHECKED_AT_KEY = 'whitedesk_authority_checked_at';

export type AuthorityRole = 'founder' | 'global_admin' | 'admin' | 'none';
export interface AuthorityChangeEvent {
  previousRole: AuthorityRole;
  role: AuthorityRole;
  enterpriseBlindId: string | null;
  enterpriseName: string | null;
  /** Set when the enterprise deleted this user and its data was erased from the phone */
  removedFromEnterprise: string | null;
}

const listeners = new Set<(e: AuthorityChangeEvent) => void>();
let lastAttemptAt = 0;

export function onAuthorityChange(listener: (e: AuthorityChangeEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitAuthorityChange(e: AuthorityChangeEvent): void {
  for (const l of listeners) {
    try {
      l(e);
    } catch (err) {
      console.warn('[authority] listener error:', err);
    }
  }
}

const nativeModule = () => NativeModules?.WhiteDeskNotificationModule;

/** Time of the last silent push the phone has not acted on yet; 0 when there is none. Survives a closed app. */
export async function getPendingAuthorityPush(): Promise<number> {
  try {
    return Number((await nativeModule()?.getAuthorityRefreshAt?.()) || 0);
  } catch {
    return 0;
  }
}

export async function isAuthorityCheckDue(ownBlindId: string, now = Date.now()): Promise<boolean> {
  if (now - lastAttemptAt < RETRY_AFTER_FAILURE_MS) return false;
  if ((await getPendingAuthorityPush()) > 0) return true;
  const [id, at] = String((await SafeSecureStore.getItemAsync(CHECKED_AT_KEY)) || '').split(':');
  const checkedAt = Number(at || 0);
  // Another identity on this phone, or a clock that was set back, counts as "never asked"
  return id !== ownBlindId || !checkedAt || checkedAt > now || now - checkedAt >= AUTHORITY_CHECK_INTERVAL_MS;
}

export function noteAuthorityAttempt(now = Date.now()): void {
  lastAttemptAt = now;
}

export async function noteAuthorityChecked(ownBlindId: string, handledPushAt: number, now = Date.now()): Promise<void> {
  await SafeSecureStore.setItemAsync(CHECKED_AT_KEY, `${ownBlindId}:${now}`);
  // Only the push that was there before the question; a newer one stays pending
  if (handledPushAt > 0) nativeModule()?.clearAuthorityRefresh?.(handledPushAt);
}
