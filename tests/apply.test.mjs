// `apply`, `revert`, `report`: the rules that stand between the agent and the user's files. No Playwright needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { renderReport } from '../playwright-self-healing/scripts/selfheal.mjs';

const SCRIPT = path.resolve('playwright-self-healing/scripts/selfheal.mjs');
const TEST_ID = 'tests/login.spec.ts > user can sign in';
const LINE = "  await page.locator('#login-button').click();";
const FIXED = "  await page.getByRole('button', { name: 'Sign in' }).click();";
const SPEC = `import { test } from '@playwright/test';\n\ntest('user can sign in', async ({ page }) => {\n${LINE}\n});\n`;

let root;
const cli = (...args) => {
  const p = spawnSync(process.execPath, [SCRIPT, ...args, '--root', root], { encoding: 'utf-8' });
  return { code: p.status, out: p.stdout + p.stderr };
};
const write = (rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const read = (rel) => readFileSync(path.join(root, rel), 'utf-8');
const session = (status = 'eligible', extra = {}) => write('.selfheal/session.json', JSON.stringify({ version: 1, tests: {
  [TEST_ID]: { file: 'tests/login.spec.ts', title: 'user can sign in', status, category: 'locator_timeout', reason: 'r',
    attempts: 0, maxAttempts: 3, pendingVerification: false, edits: [], history: [],
    firstFailure: { errorMessage: 'TimeoutError: locator.click' }, ...extra } } }));
const edit = (e) => write('.selfheal/edit.json', JSON.stringify({ test: TEST_ID, file: 'tests/login.spec.ts', oldString: LINE, newString: FIXED, ...e }));
const state = () => JSON.parse(read('.selfheal/session.json')).tests[TEST_ID];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'selfheal-apply-'));
  write('tests/login.spec.ts', SPEC);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('apply', () => {
  it('applies a valid single-locator edit and marks it for verification', () => {
    session(); edit({});
    const r = cli('apply');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Gate 2: passed/);
    assert.equal(read('tests/login.spec.ts'), SPEC.replace(LINE, FIXED));
    assert.equal(state().pendingVerification, true);
    assert.equal(state().edits[0].line, 4);
  });

  it('rejects an edit that fails Gate 2 before touching the disk', () => {
    session(); edit({ newString: "  await page.locator('#login-button').dblclick();" });
    const r = cli('apply');
    assert.equal(r.code, 1);
    assert.match(r.out, /Gate 2: .*outside the locator/);
    assert.equal(read('tests/login.spec.ts'), SPEC);
  });

  it('refuses to edit a test that Gate 1 flagged for a human', () => {
    session('flagged_for_human'); edit({});
    const r = cli('apply');
    assert.equal(r.code, 1);
    assert.match(r.out, /flagged for human/);
    assert.equal(read('tests/login.spec.ts'), SPEC);
  });

  it('refuses an edit for a test that was never run', () => {
    edit({});
    assert.match(cli('apply').out, /Run `run <test file>` first/);
  });

  it('refuses paths outside the project root', () => {
    session();
    for (const file of ['../outside.spec.ts', path.resolve(root, '..', 'x.ts')]) {
      edit({ file });
      const r = cli('apply');
      assert.notEqual(r.code, 0);
      assert.match(r.out, /outside the project root/);
    }
  });

  it('refuses files under node_modules', () => {
    session(); write('node_modules/pkg/index.js', LINE + '\n'); edit({ file: 'node_modules/pkg/index.js' });
    assert.match(cli('apply').out, /not allowed/);
  });

  it('requires oldString to be present exactly once', () => {
    session(); edit({ oldString: "  await page.locator('#nope').click();", newString: "  await page.locator('#yes').click();" });
    assert.match(cli('apply').out, /not found/);
    write('tests/login.spec.ts', SPEC + SPEC.split('\n')[3] + '\n');
    edit({});
    assert.match(cli('apply').out, /appears 2 times/);
  });

  it('works on CRLF files and keeps their line endings', () => {
    session(); write('tests/login.spec.ts', SPEC.replace(/\n/g, '\r\n'));
    edit({ oldString: `test('user can sign in', async ({ page }) => {\n${LINE}`, newString: `test('user can sign in', async ({ page }) => {\n${FIXED}` });
    const r = cli('apply');
    assert.equal(r.code, 0, r.out);
    assert.equal(read('tests/login.spec.ts'), SPEC.replace(LINE, FIXED).replace(/\n/g, '\r\n'));
  });

  it('infers the test when exactly one test is eligible', () => {
    session(); write('.selfheal/edit.json', JSON.stringify({ file: 'tests/login.spec.ts', oldString: LINE, newString: FIXED }));
    assert.equal(cli('apply').code, 0);
  });

  it('reports a malformed edit file clearly', () => {
    session(); write('.selfheal/edit.json', '{ not json');
    const r = cli('apply');
    assert.equal(r.code, 2);
    assert.match(r.out, /not valid JSON/);
  });
});

describe('revert / status / report', () => {
  it('revert reverse-applies the edits and marks the test reverted', () => {
    session(); edit({}); cli('apply');
    const r = cli('revert', TEST_ID);
    assert.equal(r.code, 0, r.out);
    assert.equal(read('tests/login.spec.ts'), SPEC);
    assert.equal(state().status, 'reverted');
  });

  it("revert doesn't overwrite a line someone changed since", () => {
    session(); edit({}); cli('apply');
    write('tests/login.spec.ts', SPEC.replace(LINE, "  await page.getByText('Changed by hand').click();"));
    assert.match(cli('revert', TEST_ID).out, /Could not revert/);
    assert.match(read('tests/login.spec.ts'), /Changed by hand/);
  });

  it('status lists the session', () => {
    session(); edit({}); cli('apply');
    assert.match(cli('status').out, /In progress.*not verified yet/);
  });

  it('renders a report with the verified diff for a healed test', () => {
    const md = renderReport({ tests: { [TEST_ID]: { status: 'healed', category: 'locator_timeout', attempts: 1, maxAttempts: 3,
      edits: [{ file: 'tests/login.spec.ts', line: 4, oldString: LINE, newString: FIXED }], firstFailure: { errorMessage: 'x' } } } }, 'T');
    assert.match(md, /1 healed · 0 need a human · 0 gave up/);
    assert.match(md, /- await page\.locator\('#login-button'\)\.click\(\);\n\+ await page\.getByRole/);
  });

  it('writes the session .gitignore so state never gets committed', () => {
    session(); edit({}); cli('apply');
    assert.equal(read('.selfheal/.gitignore'), '*\n');
  });
});
