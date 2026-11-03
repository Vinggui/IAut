// Verifies every language listed in languages.json has the same keys as en.json,
// no empty values, and the same {{placeholders}}. Exit code 1 on any problem.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'assets', 'i18n');
const load = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));

const flatten = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === 'object' ? flatten(v, p + k + '.') : [[p + k, String(v)]]);
const placeholders = (s) => [...s.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

const languages = load('languages.json');
const base = new Map(flatten(load('en.json')));
const errors = [];

if (!languages.some((l) => l.code === 'en')) errors.push('languages.json must list "en"');
for (const { code } of languages) {
  if (code === 'en') continue;
  const cur = new Map(flatten(load(`${code}.json`)));
  for (const [k, v] of base) {
    if (!cur.has(k)) errors.push(`${code}: missing key ${k}`);
    else if (!cur.get(k).trim()) errors.push(`${code}: empty value for ${k}`);
    else if (placeholders(v) !== placeholders(cur.get(k))) errors.push(`${code}: placeholder mismatch in ${k}`);
  }
  for (const k of cur.keys()) if (!base.has(k)) errors.push(`${code}: extra key ${k} (not in en.json)`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`i18n OK (${languages.length} languages, ${base.size} keys)`);
