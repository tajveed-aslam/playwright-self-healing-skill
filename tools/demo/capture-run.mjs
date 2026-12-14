#!/usr/bin/env node
// Run the skill for real, the way SKILL.md tells an agent to, and record every command and its output.
// Unzips dist/playwright-self-healing.zip (the exact upload) into a fresh copy of the demo project, then:
// run -> a bad edit (rejected by Gate 2) -> the real fix -> verify -> report.
// Writes tools/demo/demo-data.json (replayed by demo.html) and refreshes assets/example-report.md.
// Usage (repo root, after `npm install` and `node tools/build-zip.mjs`): node tools/demo/capture-run.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip } from '../zip.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOP = path.join(REPO, 'tests', '.tmp', 'demo', 'example-shop'); // inside the repo: resolves dev Playwright
const SKILL_REL = 'skills/playwright-self-healing';

rmSync(SHOP, { recursive: true, force: true });
cpSync(path.join(REPO, 'playwright-self-healing', 'assets', 'demo-project'), SHOP, { recursive: true });
for (const e of readZip(readFileSync(path.join(REPO, 'dist', 'playwright-self-healing.zip')))) {
  const dest = path.join(SHOP, SKILL_REL, e.name);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, e.data);
}

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/KEY|TOKEN|SECRET|GEMINI|OPENAI|ANTHROPIC/i.test(k)));
const run = (...args) => {
  const p = spawnSync(process.execPath, [`${SKILL_REL}/scripts/selfheal.mjs`, ...args], { cwd: SHOP, encoding: 'utf-8', env });
  return { cmd: `node ${SKILL_REL}/scripts/selfheal.mjs ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
    exit: p.status, output: (p.stdout + p.stderr).replace(/\s+$/, '').split('\n') };
};
const writeEdit = (edit) => {
  mkdirSync(path.join(SHOP, '.selfheal'), { recursive: true });
  const text = JSON.stringify(edit, null, 2);
  writeFileSync(path.join(SHOP, '.selfheal', 'edit.json'), text);
  return text;
};

const TEST = 'tests/login.spec.ts > user can sign in';
const STALE = "  await page.locator('#login-button').click();";
const data = {};

data.run1 = run('run', 'tests');
const spec = readFileSync(path.join(SHOP, 'tests', 'login.spec.ts'), 'utf-8').split('\n');
data.specExcerpt = { startLine: 25, lines: spec.slice(24, 31) };

// An agent's first idea: "just make the assertion looser". Gate 2 must refuse it.
data.badEdit = writeEdit({ test: TEST, file: 'tests/login.spec.ts',
  oldString: "  await expect(page.locator('#welcome')).toBeVisible();",
  newString: "  await expect(page.locator('#welcome')).toBeAttached();" });
data.applyBad = run('apply');

data.goodEdit = writeEdit({ test: TEST, file: 'tests/login.spec.ts', oldString: STALE,
  newString: "  await page.getByRole('button', { name: 'Sign in' }).click();" });
data.applyGood = run('apply');
data.run2 = run('run', 'tests/login.spec.ts');
data.report = run('report');

const report = readFileSync(path.join(SHOP, '.selfheal', 'report.md'), 'utf-8');
writeFileSync(path.join(REPO, 'playwright-self-healing', 'assets', 'example-report.md'), report);
writeFileSync(path.join(REPO, 'tools', 'demo', 'demo-data.json'), JSON.stringify(data, null, 2) + '\n');

for (const k of ['run1', 'applyBad', 'applyGood', 'run2', 'report']) console.log(`${k}: exit ${data[k].exit}`);
console.log('Wrote tools/demo/demo-data.json and assets/example-report.md');
