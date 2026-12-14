#!/usr/bin/env node
// Package the skill for upload: dist/playwright-self-healing.zip with SKILL.md at the ROOT of the zip.
// Checks first: SKILL.md frontmatter rules, required folders, no README inside the skill, no secrets.
// Checks after: SKILL.md is a root entry, no enclosing folder, under 50 MB, the zip itself scans clean.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPath } from './check-secrets.mjs';
import { readZip, writeZip } from './zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = path.join(ROOT, 'playwright-self-healing');
const OUT = path.join(ROOT, 'dist', 'playwright-self-healing.zip');
const EXCLUDE = new Set(['node_modules', 'test-results', 'playwright-report', '.selfheal']);

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

export function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) return null;
  return Object.fromEntries(m[1].split('\n').filter((l) => /^\w[\w-]*:/.test(l))
    .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
}

export function validateSkill(dir = SKILL) {
  const problems = [];
  const fm = frontmatter(readFileSync(path.join(dir, 'SKILL.md'), 'utf-8'));
  if (!fm) return ['SKILL.md must start with a --- frontmatter block'];
  const { name = '', description = '' } = fm;
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) problems.push(`name "${name}" must be lowercase-with-hyphens, max 64`);
  if (/claude|anthropic/.test(name)) problems.push('name must not contain "claude" or "anthropic"');
  if (!description || description.length > 1024) problems.push('description must be 1-1024 characters');
  if (/[<>]/.test(name + description)) problems.push('name/description must not contain angle brackets');
  if (readdirSync(dir).some((f) => /^readme/i.test(f))) problems.push('no README inside the skill folder');
  for (const sub of ['scripts', 'references', 'assets']) {
    try { if (!statSync(path.join(dir, sub)).isDirectory()) throw 0; } catch { problems.push(`missing ${sub}/`); }
  }
  return problems.length ? problems : { name, descriptionLength: description.length };
}

function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (EXCLUDE.has(d.name)) return [];
    const p = path.join(dir, d.name);
    return d.isDirectory() ? files(p, base) : [path.relative(base, p).split(path.sep).join('/')];
  }).sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = validateSkill();
  if (Array.isArray(result)) fail('SKILL.md / folder problems:\n  - ' + result.join('\n  - '));
  console.log(`Frontmatter OK: name=${result.name}, description ${result.descriptionLength} chars`);

  const pre = scanPath(SKILL);
  if (pre.length) fail('Refusing to build, possible secrets:\n' + pre.join('\n'));

  const entries = files(SKILL).map((name) => ({
    name, data: readFileSync(path.join(SKILL, name)), mode: name.endsWith('.mjs') ? 0o755 : 0o644,
  }));
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, writeZip(entries));

  const names = readZip(readFileSync(OUT)).map((e) => e.name);
  if (!names.includes('SKILL.md')) fail('SKILL.md is not at the root of the zip.');
  if (names.some((n) => n.startsWith('playwright-self-healing/'))) fail('Zip has an enclosing folder.');
  const size = statSync(OUT).size;
  if (size >= 50 * 1024 * 1024) fail(`Zip is ${size} bytes; the limit is 50 MB.`);
  const post = scanPath(OUT);
  if (post.length) fail('Secrets found in the zip:\n' + post.join('\n'));

  console.log(`Built ${path.relative(ROOT, OUT)} (${size.toLocaleString('en-US')} bytes, ${names.length} files, secret scan clean):`);
  for (const n of names) console.log(`  ${n}`);
}
