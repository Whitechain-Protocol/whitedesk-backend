#!/usr/bin/env node
/**
 * WhiteDesk 60-Language i18n Parity & Placeholder Guard
 * Validates JSON syntax, key parity against tr.json/en.json, non-empty values,
 * and {placeholder} consistency across all 60 locale files in src/locales/.
 */

const fs = require('fs');
const path = require('path');

const LOCALES_DIR = path.resolve(__dirname, '..', 'src', 'locales');

function flattenObject(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      flattenObject(v, fullKey, out);
    } else {
      out[fullKey] = v;
    }
  }
  return out;
}

function extractPlaceholders(str) {
  if (typeof str !== 'string') return [];
  const matches = str.match(/\{[a-zA-Z0-9_]+\}/g);
  if (!matches) return [];
  return Array.from(new Set(matches)).sort();
}

function main() {
  if (!fs.existsSync(LOCALES_DIR)) {
    console.error(`[i18n:check] Locales directory not found: ${LOCALES_DIR}`);
    process.exit(1);
  }

  const files = fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) {
    console.error('[i18n:check] No locale JSON files found.');
    process.exit(1);
  }

  const parsed = {};
  const errors = [];

  for (const file of files) {
    const code = file.replace(/\.json$/, '');
    const fullPath = path.join(LOCALES_DIR, file);
    try {
      const raw = fs.readFileSync(fullPath, 'utf8');
      parsed[code] = flattenObject(JSON.parse(raw));
    } catch (err) {
      errors.push(`${file}: JSON syntax error -> ${err.message}`);
    }
  }

  if (errors.length > 0) {
    console.error(`[i18n:check] FAILED with ${errors.length} syntax error(s):`);
    errors.forEach((e) => console.error('  - ' + e));
    process.exit(1);
  }

  const masterEn = parsed['en'];
  const masterTr = parsed['tr'];
  if (!masterEn || !masterTr) {
    console.error('[i18n:check] Missing master en.json or tr.json.');
    process.exit(1);
  }

  const enKeys = Object.keys(masterEn).sort();
  const enKeySet = new Set(enKeys);
  const trKeySet = new Set(Object.keys(masterTr));

  // Verify tr.json vs en.json parity first
  for (const k of enKeys) {
    if (!trKeySet.has(k)) errors.push(`tr.json: missing key "${k}" (present in en.json)`);
  }
  for (const k of trKeySet) {
    if (!enKeySet.has(k)) errors.push(`en.json: missing key "${k}" (present in tr.json)`);
  }

  // Verify all 60 locales against master en.json
  let missingTotal = 0;
  let extraTotal = 0;
  let emptyTotal = 0;
  let placeholderMismatchTotal = 0;

  for (const file of files) {
    const code = file.replace(/\.json$/, '');
    const map = parsed[code];
    const keys = Object.keys(map);
    const keySet = new Set(keys);

    const missing = enKeys.filter((k) => !keySet.has(k));
    const extra = keys.filter((k) => !enKeySet.has(k));

    if (missing.length > 0) {
      missingTotal += missing.length;
      errors.push(`${file}: ${missing.length} missing key(s) -> ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' ...' : ''}`);
    }
    if (extra.length > 0) {
      extraTotal += extra.length;
      errors.push(`${file}: ${extra.length} extra key(s) -> ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ' ...' : ''}`);
    }

    for (const k of enKeys) {
      if (!keySet.has(k)) continue;
      const val = map[k];
      if (typeof val === 'string' && val.trim().length === 0) {
        emptyTotal++;
        errors.push(`${file}: empty value for "${k}"`);
        continue;
      }
      const expectedPh = extractPlaceholders(masterEn[k]);
      const actualPh = extractPlaceholders(val);
      if (expectedPh.join(',') !== actualPh.join(',')) {
        placeholderMismatchTotal++;
        errors.push(`${file}: placeholder mismatch for "${k}" (expected [${expectedPh.join(', ')}], got [${actualPh.join(', ')}])`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(
      `[i18n:check] FAILED across ${files.length} locales (missing=${missingTotal}, extra=${extraTotal}, empty=${emptyTotal}, placeholders=${placeholderMismatchTotal}):`
    );
    errors.slice(0, 30).forEach((e) => console.error('  - ' + e));
    if (errors.length > 30) {
      console.error(`  ... and ${errors.length - 30} more issue(s).`);
    }
    process.exit(1);
  }

  console.log(`[i18n:check] OK: ${files.length} locales x ${enKeys.length} keys = ${files.length * enKeys.length} verified entries (0 missing, 0 extra, 0 placeholder errors).`);
}

main();
