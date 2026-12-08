import { CryptoService } from '../cryptoService';
import { csprngBytes } from '../../whitedesk-sdk';
import { HelpDeskCategory } from './types';

// Sovereign Unified Cloudflare Worker Edge Gateway (Raw /api/d1/query permanently removed)
export const WHITEDESK_BACKEND_URL = (
  process.env.EXPO_PUBLIC_BACKEND_URL || 'https://api.whitedesk.one'
).replace(/\/$/, '');

// In-memory structural performance caches
export let _roleCache: { [whiteId: string]: { role: 'founder' | 'global_admin' | 'admin' | 'none'; ts: number } } = {};
export let _categoryCache: { [appId: string]: HelpDeskCategory[] } = {};

export function invalidateHelpDeskRoleCache() {
  _roleCache = {};
  _categoryCache = {};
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
}

/**
 * Signed HTTP fetch wrapper (`whitedesk-auth-v1` — Section 7.2).
 * Signs method + path+query + SHA-256(body) + blind_id + timestamp + nonce with device's P-256 key.
 * Propagates real HTTP errors instead of swallowing them (O2 fix).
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
  }
): Promise<SignedFetchResult<T>> {
  const method = options?.method || 'GET';
  const base = (options?.baseUrl || WHITEDESK_BACKEND_URL).replace(/\/$/, '');
  const fullUrl = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : `${base}${pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl}`;

  let serializedBody: string | Uint8Array | undefined = undefined;
  const extraHeaders: Record<string, string> = { ...(options?.headers || {}) };

  if (options?.rawBytes) {
    serializedBody = options.rawBytes;
    if (!extraHeaders['Content-Type'] && !extraHeaders['content-type']) {
      extraHeaders['Content-Type'] = 'application/octet-stream';
    }
  } else if (options?.body !== undefined && options?.body !== null) {
    serializedBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    if (!extraHeaders['Content-Type'] && !extraHeaders['content-type']) {
      extraHeaders['Content-Type'] = 'application/json';
    }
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
    signal: options?.signal,
  });

  const text = await res.text().catch(() => '');
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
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

  return {
    ok: true,
    status: res.status,
    data: parsed as T,
  };
}

export async function generateCosmoAlias(role: string = 'admin'): Promise<string> {
  if (role === 'founder' || role === 'master') return 'Founder';
  if (role === 'global_admin') return 'Global Admin';
  const rnd = csprngBytes(2);
  const num = ((rnd[0] << 8) | rnd[1]) % 99 + 1;
  return `Planet-${num}`;
}
