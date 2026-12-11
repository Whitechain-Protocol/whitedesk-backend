/**
 * Naming transition (org → unit, tenant → enterprise).
 *
 * The Worker stores and returns `unit_id` / `enterprise_*`. Clients built before the rename (inWhite HelpDesk,
 * older WhiteDesk builds) still read `org_id` / `tenant_*`, so JSON responses also carry the legacy names.
 * Remove once every client reads the new names.
 */

const CURRENT_TO_LEGACY: Array<[string, string]> = [
  ['unit_id', 'org_id'],
  ['target_unit_id', 'target_org_id'],
  ['enterprise_blind_id', 'tenant_blind_id'],
  ['enterprise_name', 'tenant_name'],
  ['is_founder_enterprise', 'is_founder_tenant'],
];

const MAX_DEPTH = 8;
const MAX_MIRROR_BYTES = 4 * 1024 * 1024;

function addLegacyNames(value: any, depth: number): boolean {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return false;
  let changed = false;
  if (Array.isArray(value)) {
    for (const item of value) changed = addLegacyNames(item, depth + 1) || changed;
    return changed;
  }
  for (const [current, legacy] of CURRENT_TO_LEGACY) {
    if (value[current] !== undefined && value[legacy] === undefined) {
      value[legacy] = value[current];
      changed = true;
    }
  }
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child && typeof child === 'object') changed = addLegacyNames(child, depth + 1) || changed;
  }
  return changed;
}

export async function withLegacyUnitResponse(response: Response): Promise<Response> {
  const contentType = response.headers.get('Content-Type') || '';
  if ([101, 204, 205, 304].includes(response.status) || !response.body || !contentType.includes('application/json')) {
    return response;
  }
  const declared = Number(response.headers.get('Content-Length') || 0);
  if (declared > MAX_MIRROR_BYTES) return response;
  const text = await response.text();
  if (!text || text.length > MAX_MIRROR_BYTES || !CURRENT_TO_LEGACY.some(([current]) => text.includes(current))) {
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  const body = addLegacyNames(parsed, 0) ? JSON.stringify(parsed) : text;
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
