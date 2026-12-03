#!/usr/bin/env node
/**
 * Stage C & D — 60-Language Cross-Dictionary, Unicode Script, Leak & Microsoft Glossary Auditor
 *
 * Audits all 60 locales declared in src/i18n/languages.ts against src/locales/<locale>.json:
 *   1. Key Parity & Non-Empty Values (0 missing, 0 orphan/extra, 0 empty/null)
 *   2. Placeholder Parity ({param}, {{param}}, %s)
 *   3. Unicode Script Integrity for all non-Latin languages (\p{Script=...})
 *   4. Foreign Language Leak Guard (Turkish special chars / forbidden phrases in Latin foreign locales)
 *   5. Verbatim EN/TR Copy-Paste Guard (multi-word untranslated copies outside allowlist)
 *   6. Microsoft Terminology Collection Core Glossary Guard (scripts/i18n-glossary.json)
 *
 * Writes detailed JSON report to scripts/i18n-diff.json and exits with code 1 if any issue exists.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const LANGUAGES_TS_PATH = path.join(ROOT_DIR, 'src', 'i18n', 'languages.ts');
const LOCALES_DIR = path.join(ROOT_DIR, 'src', 'locales');
const ALLOWLIST_PATH = path.join(ROOT_DIR, 'scripts', 'i18n-allowlist.json');
const GLOSSARY_PATH = path.join(ROOT_DIR, 'scripts', 'i18n-glossary.json');
const DIFF_REPORT_PATH = path.join(ROOT_DIR, 'scripts', 'i18n-diff.json');

const STRICT_COPY_CHECK = process.argv.includes('--strict-copy');

function parseLanguagesTs() {
  const raw = fs.readFileSync(LANGUAGES_TS_PATH, 'utf8');
  const langs = [];
  const re = /\{\s*code:\s*'([^']+)'\s*,\s*name:\s*'([^']+)'\s*,\s*nativeName:\s*'([^']+)'([^}]*)\}/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const extra = m[4] || '';
    const rtl = /rtl:\s*true/.test(extra);
    const scriptMatch = extra.match(/script:\s*'([^']+)'/);
    langs.push({
      code: m[1],
      name: m[2],
      nativeName: m[3],
      rtl,
      script: scriptMatch ? scriptMatch[1] : null,
    });
  }
  return langs;
}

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
  const matches = str.match(/\{\{[a-zA-Z0-9_]+\}\}|\{[a-zA-Z0-9_]+\}|%[sd]/g);
  if (!matches) return [];
  return Array.from(new Set(matches)).sort();
}

function buildScriptRegex(scriptName) {
  if (scriptName === 'Japanese') {
    return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
  }
  return new RegExp(`\\p{Script=${scriptName}}`, 'u');
}

function stripTechnicalTokens(text, tokens) {
  let cleaned = String(text || '');
  cleaned = cleaned.replace(/\{\{[a-zA-Z0-9_]+\}\}|\{[a-zA-Z0-9_]+\}|%[sd]/g, ' ');
  cleaned = cleaned.replace(/https?:\/\/\S+/g, ' ');
  for (const tok of tokens) {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(escaped, 'gi'), ' ');
  }
  return cleaned.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function main() {
  if (!fs.existsSync(LANGUAGES_TS_PATH)) {
    console.error(`[i18n:audit] Missing ${LANGUAGES_TS_PATH}`);
    process.exit(1);
  }

  const languages = parseLanguagesTs();
  if (languages.length !== 60) {
    console.error(`[i18n:audit] Expected 60 languages in src/i18n/languages.ts, found ${languages.length}`);
    process.exit(1);
  }

  const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  const glossary = JSON.parse(fs.readFileSync(GLOSSARY_PATH, 'utf8'));
  const exactAllowed = new Set(allowlist.exactAllowedValues || []);
  const skipCopyKeys = new Set(allowlist.skipVerbatimCopyKeys || []);
  const techTokens = allowlist.brandAndTechnicalTokens || [];
  const forbiddenTrLeaks = glossary.forbiddenTurkishLeaksInForeignLocales || [];

  const parsed = {};
  const issues = [];
  const warnings = [];

  for (const lang of languages) {
    const filePath = path.join(LOCALES_DIR, `${lang.code}.json`);
    if (!fs.existsSync(filePath)) {
      issues.push({ locale: lang.code, type: 'missing_file', key: '*', detail: `Missing src/locales/${lang.code}.json` });
      continue;
    }
    try {
      parsed[lang.code] = flattenObject(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    } catch (err) {
      issues.push({ locale: lang.code, type: 'json_syntax', key: '*', detail: err.message });
    }
  }

  const masterEn = parsed['en'];
  const masterTr = parsed['tr'];
  if (!masterEn || !masterTr) {
    console.error('[i18n:audit] Master en.json or tr.json missing or invalid.');
    process.exit(1);
  }

  const enKeys = Object.keys(masterEn).sort();
  const enKeySet = new Set(enKeys);

  // Turkish-exclusive diacritics (excluding az/uz/ro/etc. that legitimately share some letters like ş/ğ/ı/İ -> only flag Turkish-specific patterns for non-Turkic Latin locales)
  const turkicLocales = new Set(['tr', 'az', 'uz', 'kk', 'ky']);
  const trExclusiveChars = /[ğĞıİ]/;

  for (const lang of languages) {
    const map = parsed[lang.code];
    if (!map) continue;
    const keys = Object.keys(map);
    const keySet = new Set(keys);

    // 1. Key Parity
    for (const k of enKeys) {
      if (!keySet.has(k)) {
        issues.push({ locale: lang.code, type: 'missing_key', key: k, detail: 'Key missing compared to en.json' });
      }
    }
    for (const k of keys) {
      if (!enKeySet.has(k)) {
        issues.push({ locale: lang.code, type: 'extra_key', key: k, detail: 'Orphan key not present in en.json' });
      }
    }

    const scriptRe = lang.script ? buildScriptRegex(lang.script) : null;

    for (const k of enKeys) {
      if (!keySet.has(k)) continue;
      const val = map[k];

      // 1b. Non-empty value
      if (val === null || val === undefined || (typeof val === 'string' && val.trim().length === 0)) {
        issues.push({ locale: lang.code, type: 'empty_value', key: k, detail: 'Empty or null translation value' });
        continue;
      }
      if (typeof val !== 'string') continue;

      // 2. Placeholder Parity
      const expectedPh = extractPlaceholders(masterEn[k]);
      const actualPh = extractPlaceholders(val);
      if (expectedPh.join(',') !== actualPh.join(',')) {
        issues.push({
          locale: lang.code,
          type: 'placeholder_mismatch',
          key: k,
          detail: `Expected [${expectedPh.join(', ')}], got [${actualPh.join(', ')}]`,
        });
      }

      // 3. Unicode Script Integrity (Non-Latin locales)
      if (scriptRe && !exactAllowed.has(val.trim()) && !skipCopyKeys.has(k)) {
        const stripped = stripTechnicalTokens(val, techTokens);
        if (stripped.length >= 3 && !scriptRe.test(val)) {
          issues.push({
            locale: lang.code,
            type: 'script_mismatch',
            key: k,
            detail: `Expected ${lang.script} script, got "${val.slice(0, 60)}"`,
          });
        }
      }

      // 4. Turkish Leak Check in Non-Turkic Foreign Locales
      if (!turkicLocales.has(lang.code) && !skipCopyKeys.has(k)) {
        if (trExclusiveChars.test(val)) {
          issues.push({
            locale: lang.code,
            type: 'turkish_char_leak',
            key: k,
            detail: `Turkish character leak in ${lang.code}: "${val.slice(0, 60)}"`,
          });
        } else {
          for (const phrase of forbiddenTrLeaks) {
            if (new RegExp(`\\b${phrase}\\b`, 'i').test(val)) {
              issues.push({
                locale: lang.code,
                type: 'turkish_phrase_leak',
                key: k,
                detail: `Turkish phrase "${phrase}" leaked into ${lang.code}: "${val.slice(0, 60)}"`,
              });
              break;
            }
          }
        }
      }

      // 5. Verbatim EN/TR Copy-Paste Detection (2+ word untranslated strings)
      if (lang.code !== 'en' && lang.code !== 'tr' && !skipCopyKeys.has(k) && !exactAllowed.has(val.trim())) {
        const stripped = stripTechnicalTokens(val, techTokens);
        const wordCount = stripped ? stripped.split(/\s+/).length : 0;
        if (wordCount >= 3 && (val.trim() === String(masterTr[k] || '').trim())) {
          issues.push({
            locale: lang.code,
            type: 'untranslated_tr_copy',
            key: k,
            detail: `Verbatim Turkish copy in ${lang.code}: "${val.slice(0, 60)}"`,
          });
        } else if (STRICT_COPY_CHECK && wordCount >= 3 && val.trim() === String(masterEn[k] || '').trim()) {
          warnings.push({
            locale: lang.code,
            type: 'untranslated_en_copy',
            key: k,
            detail: `Verbatim English copy in ${lang.code}: "${val.slice(0, 60)}"`,
          });
        }
      }

      // 6. Microsoft Terminology Collection Core Glossary Compliance
      const glossaryEntry = glossary.coreTerms?.[k];
      if (glossaryEntry && glossaryEntry[lang.code]) {
        const accepted = glossaryEntry[lang.code];
        if (!accepted.includes(val.trim())) {
          issues.push({
            locale: lang.code,
            type: 'microsoft_glossary_mismatch',
            key: k,
            detail: `Expected one of [${accepted.join(' | ')}], got "${val.trim()}"`,
          });
        }
      }
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    localesChecked: languages.length,
    keysPerLocale: enKeys.length,
    totalEntries: languages.length * enKeys.length,
    totalIssues: issues.length,
    totalWarnings: warnings.length,
    byType: issues.reduce((acc, it) => {
      acc[it.type] = (acc[it.type] || 0) + 1;
      return acc;
    }, {}),
    issues: issues.slice(0, 500),
    warnings: warnings.slice(0, 200),
  };

  fs.writeFileSync(DIFF_REPORT_PATH, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  if (issues.length > 0) {
    console.error(`[i18n:audit] FAILED: ${issues.length} issue(s) across ${languages.length} locales ->`, summary.byType);
    for (const it of issues.slice(0, 25)) {
      console.error(`  - [${it.locale}] ${it.type} (${it.key}): ${it.detail}`);
    }
    if (issues.length > 25) {
      console.error(`  ... see scripts/i18n-diff.json for full report (${issues.length} total).`);
    }
    process.exit(1);
  }

  console.log(
    `[i18n:audit] OK: ${languages.length} locales x ${enKeys.length} keys = ${languages.length * enKeys.length} entries verified (0 missing, 0 extra, 0 placeholder, 0 script, 0 leak, 0 Microsoft glossary errors).`
  );
}

main();
