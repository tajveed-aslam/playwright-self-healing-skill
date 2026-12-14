#!/usr/bin/env node
// Scan files (and the contents of zip archives) for API keys, tokens, private keys and .env files.
// Usage: node tools/check-secrets.mjs [path ...]   (default: the repo root). Exit 1 if anything is found.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip } from './zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.tmp', 'test-results', 'playwright-report']);

export const PATTERNS = {
  'Google/Gemini API key': /AIza[0-9A-Za-z_-]{35}/g,
  'OpenAI/Anthropic-style key': /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g,
  'GitHub token': /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  'Slack token': /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  'AWS access key': /\bAKIA[0-9A-Z]{16}\b/g,
  'Private key': /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
  JWT: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  'Connection string with password': /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:/@]+:[^\s@/]+@/g,
  'Hard-coded secret assignment': /\b(?:api[_-]?key|secret|token|password|passwd)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/gi,
};

export function scanText(text, where) {
  const findings = [];
  for (const [name, re] of Object.entries(PATTERNS)) {
    for (const m of text.matchAll(re)) findings.push(`${where}:${text.slice(0, m.index).split('\n').length}: ${name}`);
  }
  return findings;
}

const isEnvFile = (name) => {
  const base = name.split('/').pop();
  return base === '.env' || (base.startsWith('.env.') && base !== '.env.example');
};

function walk(p) {
  if (statSync(p).isFile()) return [p];
  return readdirSync(p, { withFileTypes: true }).flatMap((d) =>
    SKIP_DIRS.has(d.name) ? [] : walk(path.join(p, d.name)));
}

export function scanPath(target) {
  const findings = [];
  for (const file of walk(target)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/') || file;
    if (isEnvFile(path.basename(file))) findings.push(`${rel}: .env file`);
    const buf = readFileSync(file);
    if (file.endsWith('.zip')) {
      for (const e of readZip(buf)) {
        if (isEnvFile(e.name)) findings.push(`${rel}!${e.name}: .env file`);
        findings.push(...scanText(e.data.toString('utf-8'), `${rel}!${e.name}`));
      }
    } else findings.push(...scanText(buf.toString('utf-8'), rel));
  }
  return findings;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targets = process.argv.slice(2).map((p) => path.resolve(p));
  const findings = (targets.length ? targets : [ROOT]).flatMap(scanPath);
  for (const f of findings) console.log(`SECRET? ${f}`);
  console.log(`Secret scan: ${findings.length} finding(s)`);
  process.exitCode = findings.length ? 1 : 0;
}
