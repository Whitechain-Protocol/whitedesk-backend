#!/usr/bin/env node
/**
 * i18n:keys — Code ↔ Locale Key Existence Gate
 *
 * Every literal key passed to t()/getLabel()/i18nService.t() (and every
 * `labelKey` / `i18nKey` field) must exist as a string in src/locales/en.json.
 * A missing key renders as the raw key on screen (e.g. "provisioning.role_founder").
 * Locale parity across the 60 languages is enforced separately by i18n-audit.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en.json'), 'utf8'));

const lookup = (key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), en);

const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', '__tests__', 'locales'].includes(entry.name)) walk(p);
    } else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      files.push(p);
    }
  }
};
walk(path.join(ROOT, 'src'));
for (const f of ['App.tsx', 'index.js']) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p)) files.push(p);
}

const KEY = '([A-Za-z0-9_]+(?:\\.[A-Za-z0-9_-]+)+)';
const patterns = [
  new RegExp(`\\b(?:t|getLabel|tr|translate|i18n\\.t|i18nService\\.t)\\(\\s*(['"\`])${KEY}\\1`, 'g'),
  new RegExp(`\\b(?:labelKey|i18nKey)\\s*:\\s*(['"\`])${KEY}\\1`, 'g'),
];

const problems = [];
let checked = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      const key = m[2];
      checked++;
      const value = lookup(key);
      if (typeof value !== 'string') {
        const line = src.slice(0, m.index).split('\n').length;
        const rel = path.relative(ROOT, file).replace(/\\/g, '/');
        problems.push(`${rel}:${line}  ${key}  (${value === undefined ? 'missing' : 'not a string'})`);
      }
    }
  }
}

if (problems.length) {
  console.error(`[i18n:keys] FAIL: ${problems.length} key(s) used in code are missing from src/locales/en.json:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`[i18n:keys] OK: ${checked} literal key references in ${files.length} files resolve in en.json.`);
