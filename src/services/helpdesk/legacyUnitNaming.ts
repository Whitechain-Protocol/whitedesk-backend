/**
 * Unit naming transition (org → unit).
 *
 * A sub-division of an enterprise is a `unit` (`unit_id`, `target_unit_id`). Data written before the rename
 * (device caches, relay payloads from older builds, responses from a Worker not yet deployed) still carries
 * `org_id` / `target_org_id` / `organization_id`. These helpers keep both directions working during the transition.
 */

const LEGACY_TO_UNIT: Array<[string, string]> = [
  ['org_id', 'unit_id'],
  ['organization_id', 'unit_id'],
  ['target_org_id', 'target_unit_id'],
  ['reassign_org_id', 'reassign_unit_id'],
];

const MAX_DEPTH = 8;

function walk(value: any, depth: number, fn: (obj: Record<string, any>) => void): void {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, fn);
    return;
  }
  fn(value);
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child && typeof child === 'object') walk(child, depth + 1, fn);
  }
}

/** Incoming data: adds `unit_id` (etc.) where only the legacy name is present. Mutates and returns the value. */
export function normalizeLegacyUnitFields<T>(value: T): T {
  walk(value, 0, (obj) => {
    for (const [legacy, unit] of LEGACY_TO_UNIT) {
      if (obj[unit] === undefined && obj[legacy] !== undefined) obj[unit] = obj[legacy];
    }
  });
  return value;
}

/** Outgoing request bodies: also sends the legacy names so a Worker that is not yet deployed reads the same unit. */
export function withLegacyUnitFields<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const json = JSON.stringify(value);
  if (!json || !json.includes('unit_id"')) return value;
  const copy = JSON.parse(json);
  walk(copy, 0, (obj) => {
    for (const [legacy, unit] of LEGACY_TO_UNIT) {
      if (legacy === 'organization_id') continue;
      if (obj[legacy] === undefined && obj[unit] !== undefined) obj[legacy] = obj[unit];
    }
  });
  return copy;
}
