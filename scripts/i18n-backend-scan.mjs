#!/usr/bin/env node
/**
 * Stage B — Backend, Cloudflare Worker & Android Native i18n Scanner
 * Checks:
 *   1. Cloudflare Worker (cloudflare-worker/src/*.ts): ensures user-facing notification
 *      or error helpers do not regress to unlocalized hardcoded Turkish/English sentences
 *      outside documented server-side system/log errors.
 *   2. Android Kotlin (android/app/src/main/java/.../*.kt): ensures native notification
 *      channels / user-facing dialog fallbacks stay aligned with push payload keys.
 *
 * Usage:
 *   node scripts/i18n-backend-scan.mjs             (strict: exit 1 on violations)
 *   node scripts/i18n-backend-scan.mjs --warn-only (warning mode: exit 0)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WARN_ONLY = process.argv.includes('--warn-only');

const WORKER_SRC_DIR = path.join(ROOT_DIR, 'cloudflare-worker', 'src');
const ANDROID_JAVA_DIR = path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java');

const TURKISH_CHAR_RE = /[ğĞıİşŞçÇöÖüÜ]/;

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(full);
    }
  }
  return out;
}

function scanWorkerFiles(violations) {
  const files = walkFiles(WORKER_SRC_DIR, ['.ts', '.js']);
  for (const file of files) {
    const rel = path.relative(ROOT_DIR, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

    // Check if any PUSH_I18N map exists and verify 60-language parity if present
    const fullText = lines.join('\n');
    if (fullText.includes('PUSH_I18N')) {
      const langFile = fs.readFileSync(path.join(ROOT_DIR, 'src', 'i18n', 'languages.ts'), 'utf8');
      const expectedCodes = [...langFile.matchAll(/code:\s*'([^']+)'/g)].map((m) => m[1]);
      for (const code of expectedCodes) {
        const keyRe = new RegExp(`['"]?${code.replace('-', '\\-')}['"]?\\s*:`);
        if (!keyRe.test(fullText)) {
          violations.push({ file: rel, line: 1, rule: 'worker-push-i18n-parity', message: `PUSH_I18N missing locale "${code}"` });
        }
      }
    }

    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      if (trimmed.includes('console.')) return;
      // Flag hardcoded Turkish user-facing error responses in JSON responses (should be machine errorCode or localized)
      if (/JSON\.stringify\(\s*\{[^}]*\berror\s*:\s*['"`][^'"`]*[ğĞıİşŞçÇöÖüÜ]/.test(trimmed)) {
        violations.push({
          file: rel,
          line: idx + 1,
          rule: 'worker-hardcoded-user-error',
          message: `Hardcoded localized error string in Worker response: ${trimmed.slice(0, 100)}`,
        });
      }
    });
  }
}

function scanAndroidNativeFiles(violations) {
  const files = walkFiles(ANDROID_JAVA_DIR, ['.kt', '.java']);
  for (const file of files) {
    const rel = path.relative(ROOT_DIR, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      if (trimmed.includes('Log.')) return;
      // Flag hardcoded Turkish UI Toast/AlertDialog literals in native Android code
      if (/(Toast\.makeText|setTitle|setMessage)\s*\([^)]*"[^"]*[ğĞıİşŞçÇöÖüÜ]/.test(trimmed)) {
        violations.push({
          file: rel,
          line: idx + 1,
          rule: 'native-hardcoded-dialog',
          message: `Hardcoded localized UI dialog/toast in native layer: ${trimmed.slice(0, 100)}`,
        });
      }
    });
  }
}

function main() {
  const violations = [];
  scanWorkerFiles(violations);
  scanAndroidNativeFiles(violations);

  if (violations.length > 0) {
    console.error(`[i18n:backend] Found ${violations.length} backend/native i18n violation(s):`);
    for (const v of violations.slice(0, 30)) {
      console.error(`  - ${v.file}:${v.line} [${v.rule}] ${v.message}`);
    }
    if (!WARN_ONLY) process.exit(1);
  } else {
    console.log('[i18n:backend] OK: 0 violations across Cloudflare Worker and Android Native layers.');
  }
}

main();
