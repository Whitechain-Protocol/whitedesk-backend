import { CryptoService } from '../cryptoService';
import { csprngBytes } from '../../whitedesk-sdk';
import { HelpDeskCategory } from './types';
import { normalizeLegacyUnitFields, withLegacyUnitFields } from './legacyUnitNaming';

// Sovereign Unified Cloudflare Worker Edge Gateway (Raw /api/d1/query permanently removed)
export const WHITEDESK_BACKEND_URL = (
  process.env.EXPO_PUBLIC_BACKEND_URL || 'https://api.whitedesk.one'
).replace(/\/$/, '');

// In-memory structural performance caches
export let _roleCache: { [whiteId: string]: { role: 'founder' | 'global_admin' | 'admin' | 'none'; ts: number } } = {};
export let _categoryCache: { [appId: string]: HelpDeskCategory[] } = {};

interface EtagCacheEntry {
  etag: string;
  data: any;
  ts: number;
}

const MAX_ETAG_CACHE_ENTRIES = 64;
const _etagCache = new Map<string, EtagCacheEntry>();

const unreachableListeners = new Set<() => void>();

/** Called when a request could not reach the server at all. */
export function onBackendUnreachable(listener: () => void): () => void {
  unreachableListeners.add(listener);
  return () => unreachableListeners.delete(listener);
}

export function clearHttpEtagCache(): void {
  _etagCache.clear();
}

export function invalidateHelpDeskRoleCache() {
  _roleCache = {};
  _categoryCache = {};
  _etagCache.clear();
}

export function clearCategoryCache() {
  _categoryCache = {};
}

export function generateTicketId(isDiscussion: boolean = false): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const rnd = csprngBytes(6);
  let rand = '';
  for (let i = 0; i < 6; i++) {
    rand += chars.charAt(rnd[i] % chars.length);
  }
  return isDiscussion ? `DSC-${rand}` : `TKT-${rand}`;
}

export interface SignedFetchResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  offline?: boolean;
  timedOut?: boolean;
  notModified?: boolean;
}

/**
 * Signed HTTP fetch wrapper (`whitedesk-auth-v1` — Section 7.2) with:
 * 1. P-256 ECDSA signed headers (`method + path+query + SHA-256(body) + blind_id + timestamp + nonce`)
 * 2. Automatic `AbortController` timeout (`5500ms` default, `30000ms` for binary uploads, configurable `timeoutMs`)
 * 3. `ETag` / `If-None-Match` (`304 Not Modified`) conditional GET caching (0-byte revalidation)
 * 4. Complete offline / timeout / DNS / 5xx isolation (never throws unhandled rejections)
 */
export async function signedApiFetch<T = any>(
  pathOrUrl: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: any;
    rawBytes?: Uint8Array;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    baseUrl?: string;
    timeoutMs?: number;
    skipEtagCache?: boolean;
  }
): Promise<SignedFetchResult<T>> {
  const method = options?.method || 'GET';
  const base = (options?.baseUrl || WHITEDESK_BACKEND_URL).replace(/\/$/, '');
  const fullUrl = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : `${base}${pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl}`;

  const defaultTimeout = options?.rawBytes ? 30_000 : 5_500;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : defaultTimeout;

  const controller = new AbortController();
  let didTimeout = false;
  const timeoutHandle = setTimeout(() => {
    didTimeout = true;
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);

  let callerAbortHandler: (() => void) | null = null;
  if (options?.signal) {
    if (options.signal.aborted) {
      clearTimeout(timeoutHandle);
      return {
        ok: false,
        status: 0,
        data: null,
        error: 'ERR_ABORTED',
        offline: true,
      };
    }
    callerAbortHandler = () => {
      try {
        controller.abort();
      } catch {}
    };
    options.signal.addEventListener('abort', callerAbortHandler, { once: true });
  }

  try {
    let serializedBody: string | Uint8Array | undefined = undefined;
    const extraHeaders: Record<string, string> = { ...(options?.headers || {}) };

    if (options?.rawBytes) {
      serializedBody = options.rawBytes;
      if (!extraHeaders['Content-Type'] && !extraHeaders['content-type']) {
        extraHeaders['Content-Type'] = 'application/octet-stream';
      }
    } else if (options?.body !== undefined && options?.body !== null) {
      serializedBody =
        typeof options.body === 'string' ? options.body : JSON.stringify(withLegacyUnitFields(options.body));
      if (!extraHeaders['Content-Type'] && !extraHeaders['content-type']) {
        extraHeaders['Content-Type'] = 'application/json';
      }
    }

    const useEtag =
      method === 'GET' &&
      !options?.skipEtagCache &&
      !fullUrl.includes('/api/relay/inbox') &&
      !fullUrl.includes('/api/signal');

    const cachedEtagEntry = useEtag ? _etagCache.get(fullUrl) : undefined;
    if (cachedEtagEntry && !extraHeaders['If-None-Match'] && !extraHeaders['if-none-match']) {
      extraHeaders['If-None-Match'] = cachedEtagEntry.etag;
    }

    const authHeaders = await CryptoService.buildSignedHeaders(
      method,
      fullUrl,
      serializedBody ?? null
    );

    const res = await fetch(fullUrl, {
      method,
      headers: {
        Accept: 'application/json',
        ...extraHeaders,
        ...authHeaders,
      },
      body: method === 'GET' ? undefined : (serializedBody as any),
      signal: controller.signal,
    });

    if (res.status === 304 && cachedEtagEntry) {
      cachedEtagEntry.ts = Date.now();
      return {
        ok: true,
        status: 200,
        data: cachedEtagEntry.data as T,
        notModified: true,
      };
    }

    const text = await res.text().catch(() => '');
    let parsed: any = null;
    try {
      parsed = text ? normalizeLegacyUnitFields(JSON.parse(text)) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: parsed,
        error: parsed?.error || text || `HTTP ${res.status}`,
      };
    }

    if (useEtag && parsed !== null) {
      const responseEtag = res.headers?.get?.('etag') || res.headers?.get?.('ETag');
      if (responseEtag) {
        if (_etagCache.size >= MAX_ETAG_CACHE_ENTRIES && !_etagCache.has(fullUrl)) {
          const oldestKey = _etagCache.keys().next().value;
          if (oldestKey) _etagCache.delete(oldestKey);
        }
        _etagCache.set(fullUrl, {
          etag: responseEtag,
          data: parsed,
          ts: Date.now(),
        });
      }
    } else if (method !== 'GET') {
      // Mutation invalidates cached GET snapshots so next read sees fresh state
      _etagCache.clear();
    }

    return {
      ok: true,
      status: res.status,
      data: parsed as T,
    };
  } catch (err: any) {
    const isAbort = didTimeout || err?.name === 'AbortError';
    if (!options?.signal?.aborted) unreachableListeners.forEach((l) => l());
    return {
      ok: false,
      status: 0,
      data: null,
      error: isAbort ? 'ERR_NETWORK_TIMEOUT' : err?.message || 'ERR_NETWORK_UNREACHABLE',
      offline: true,
      timedOut: didTimeout,
    };
  } finally {
    clearTimeout(timeoutHandle);
    if (options?.signal && callerAbortHandler) {
      try {
        options.signal.removeEventListener('abort', callerAbortHandler);
      } catch {}
    }
  }
}

/**
 * No auto-generated display names: an alias exists only when the person (or inviter) typed one.
 * Kept as a function so existing callers fall back to an empty alias.
 */
export async function generateCosmoAlias(_role: string = 'admin'): Promise<string> {
  return '';
}
