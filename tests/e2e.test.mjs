// End to end with real Playwright and Chromium, run the way SKILL.md tells an agent to, with every key-like
// environment variable removed. Skipped when @playwright/test isn't installed (npm install at the repo root).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const REPO = path.resolve('.');
const SCRIPT = path.join(REPO, 'playwright-self-healing/scripts/selfheal.mjs');
const DEMO = path.join(REPO, 'playwright-self-healing/assets/demo-project');
const WORK = path.join(REPO, 'tests/.tmp/e2e'); // inside the repo so the demo resolves the dev @playwright/test

let havePlaywright = true;
try { createRequire(path.join(REPO, 'package.json')).resolve('@playwright/test/package.json'); } catch { havePlaywright = false; }

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/KEY|TOKEN|SECRET|GEMINI|OPENAI|ANTHROPIC/i.test(k)));

function project(name) {
  const dir = path.join(WORK, name);
  rmSync(dir, { recursive: true, force: true });
  cpSync(DEMO, dir, { recursive: true });
  return dir;
}
const cli = (dir, ...args) => {
  const p = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf-8', env });
  return { code: p.status, out: p.stdout + p.stderr };
};
const editFile = (dir, e) => writeFileSync(path.join(dir, '.selfheal/edit.json'), JSON.stringify(e));
const SIGN_IN = 'tests/login.spec.ts > user can sign in';
const STALE = "  await page.locator('#login-button').click();";

describe('end to end with Playwright', { skip: !havePlaywright && 'npm install at the repo root to run' }, () => {
  before(() => mkdirSync(WORK, { recursive: true }));
  after(() => rmSync(WORK, { recursive: true, force: true }));

  it('classifies the demo failures, heals the stale selector and reports', () => {
    const dir = project('heal');
    const original = readFileSync(path.join(dir, 'tests/login.spec.ts'), 'utf-8');

    const first = cli(dir, 'run', 'tests');
    assert.equal(first.code, 10, first.out);
    assert.match(first.out, /cart total adds up the items[\s\S]*assertion_mismatch — NOT eligible/);
    assert.match(first.out, /user can sign in[\s\S]*locator_timeout — eligible/);
    assert.match(first.out, /Page snapshot at failure \(error-context\):[\s\S]*button "Sign in"/);

    editFile(dir, { test: SIGN_IN, file: 'tests/login.spec.ts', oldString: STALE,
      newString: "  await page.getByRole('button', { name: 'Sign in' }).click();" });
    assert.equal(cli(dir, 'apply').code, 0);

    const verify = cli(dir, 'run', 'tests/login.spec.ts');
    assert.equal(verify.code, 0, verify.out);
    assert.match(verify.out, /1 healed/);

    const report = cli(dir, 'report').out;
    assert.match(report, /1 healed · 1 need a human · 0 gave up/);
    assert.notEqual(readFileSync(path.join(dir, 'tests/login.spec.ts'), 'utf-8'), original);
    assert.ok(existsSync(path.join(dir, '.selfheal/report.md')));
  });

  it('gives up after 3 wrong fixes and restores the file byte for byte', () => {
    const dir = project('giveup');
    const original = readFileSync(path.join(dir, 'tests/login.spec.ts'), 'utf-8');
    assert.equal(cli(dir, 'run', 'tests/login.spec.ts').code, 10);

    let current = STALE;
    for (const [i, wrong] of ['#nope-1', '#nope-2', '#nope-3'].entries()) {
      const next = `  await page.locator('${wrong}').click();`;
      editFile(dir, { test: SIGN_IN, file: 'tests/login.spec.ts', oldString: current, newString: next });
      assert.equal(cli(dir, 'apply').code, 0);
      current = next;
      const run = cli(dir, 'run', 'tests/login.spec.ts');
      assert.match(run.out, i < 2 ? /attempt \d\/3/ : /gave_up/);
    }
    assert.equal(readFileSync(path.join(dir, 'tests/login.spec.ts'), 'utf-8'), original);
    editFile(dir, { test: SIGN_IN, file: 'tests/login.spec.ts', oldString: STALE, newString: "  await page.getByText('x').click();" });
    assert.match(cli(dir, 'apply').out, /gave up; Gate 1 does not allow/);
  });

  it('reverts and flags a "fix" that turns the failure into a value mismatch', () => {
    const dir = project('mismatch');
    const source = [
      "import { test, expect } from '@playwright/test';",
      "test('shows the price', async ({ page }) => {",
      "  await page.setContent('<p data-testid=\"total\">$4.00</p><p data-testid=\"price\">$5.00</p>');",
      "  const price = page.locator('#price');",
      "  await expect(price).toHaveText('$5.00', { timeout: 1500 });",
      '});', ''].join('\n');
    writeFileSync(path.join(dir, 'tests/price.spec.ts'), source);
    const id = 'tests/price.spec.ts > shows the price';
    assert.match(cli(dir, 'run', 'tests/price.spec.ts').out, /element_not_found — eligible/);

    // Inside expect(...) Gate 2 refuses the change...
    editFile(dir, { test: id, file: 'tests/price.spec.ts', oldString: "  await expect(price).toHaveText('$5.00', { timeout: 1500 });",
      newString: "  await expect(page.getByTestId('total')).toHaveText('$5.00', { timeout: 1500 });" });
    assert.match(cli(dir, 'apply').out, /expect\(\.\.\.\) assertion/);

    // ...a locator line outside it passes Gate 2, but it points at the wrong element ($4.00, not $5.00).
    editFile(dir, { test: id, file: 'tests/price.spec.ts', oldString: "  const price = page.locator('#price');",
      newString: "  const price = page.getByTestId('total');" });
    assert.equal(cli(dir, 'apply').code, 0);
    const verify = cli(dir, 'run', 'tests/price.spec.ts');
    assert.equal(verify.code, 20, verify.out);
    assert.match(verify.out, /After the fix the failure became "assertion_mismatch"/);
    assert.equal(readFileSync(path.join(dir, 'tests/price.spec.ts'), 'utf-8'), source);
  });

  it('reports a clear error outside a Playwright project', () => {
    const dir = path.join(WORK, 'empty');
    mkdirSync(dir, { recursive: true });
    const r = spawnSync(process.execPath, [SCRIPT, 'run', '.', '--root', path.parse(REPO).root], { encoding: 'utf-8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /@playwright\/test is not installed/);
  });
});
