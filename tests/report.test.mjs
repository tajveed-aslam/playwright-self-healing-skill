// Playwright JSON report parsing and snapshot lookup, against fixture objects (no Playwright run needed).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  findSnapshot, interpretReport, pageSnapshotFromErrorContext, pickBestError, stripAnsi,
} from '../playwright-self-healing/scripts/lib/playwright-report.mjs';

const ROOT = path.resolve('/project');
const report = (suites, rootDir = path.join(ROOT, 'tests')) => ({ config: { rootDir }, suites });
const spec = (title, results, extra = {}) => ({ title, file: 'login.spec.ts', line: 5, column: 1,
  tests: [{ projectName: 'chromium', status: results.some((r) => r.status !== 'passed') ? 'unexpected' : 'expected', results }], ...extra });

describe('interpretReport', () => {
  it('reports every test as passed when nothing failed', () => {
    const tests = interpretReport(report([{ specs: [spec('ok', [{ status: 'passed' }])] }]), ROOT);
    assert.deepEqual(tests.map((t) => [t.id, t.passed]), [['tests/login.spec.ts > ok', true]]);
  });

  it('extracts a failing test from nested suites (file -> describe -> spec), paths relative to the project', () => {
    const failed = { status: 'failed', errors: [{ message: 'boom', location: { file: path.join(ROOT, 'tests', 'login.spec.ts'), line: 9 } }] };
    const tests = interpretReport(report([{ suites: [{ specs: [spec('sign in', [failed])] }] }]), ROOT);
    assert.equal(tests[0].passed, false);
    assert.equal(tests[0].errorMessage, 'boom');
    assert.deepEqual(tests[0].location, { file: 'tests/login.spec.ts', line: 9 });
  });

  it('falls back to the spec location when the error has none', () => {
    const tests = interpretReport(report([{ specs: [spec('x', [{ status: 'timedOut', error: { message: 'Test timeout' } }])] }]), ROOT);
    assert.deepEqual(tests[0].location, { file: 'tests/login.spec.ts', line: 5 });
  });

  it('handles a report with no suites at all', () => {
    assert.deepEqual(interpretReport({}, ROOT), []);
  });

  it('treats a flaky test (failed, then passed on retry) as passing but marks it', () => {
    const s = spec('retry', [{ status: 'failed', error: { message: 'x' } }, { status: 'passed' }]);
    s.tests[0].status = 'flaky';
    const [t] = interpretReport(report([{ specs: [s] }]), ROOT);
    assert.deepEqual([t.passed, t.flaky], [true, true]);
  });

  it('gives each browser project its own id when several ran the test', () => {
    const s = { title: 't', file: 'a.spec.ts', line: 1, tests: [
      { projectName: 'chromium', status: 'unexpected', results: [{ status: 'failed', error: { message: 'x' } }] },
      { projectName: 'firefox', status: 'unexpected', results: [{ status: 'failed', error: { message: 'x' } }] }] };
    const ids = interpretReport(report([{ specs: [s] }]), ROOT).map((t) => t.id);
    assert.deepEqual(ids, ['tests/a.spec.ts > t [chromium]', 'tests/a.spec.ts > t [firefox]']);
  });

  it('disambiguates duplicate titles in one file with the line number', () => {
    const a = spec('same', [{ status: 'passed' }]);
    const b = { ...spec('same', [{ status: 'passed' }]), line: 20 };
    const ids = interpretReport(report([{ specs: [a, b] }]), ROOT).map((t) => t.id);
    assert.deepEqual(ids, ['tests/login.spec.ts:5 > same', 'tests/login.spec.ts:20 > same']);
  });
});

describe('pickBestError / stripAnsi', () => {
  it('prefers the detailed errors[] entry with a location over the generic wrapper', () => {
    const best = pickBestError({ error: { message: 'Test timeout of 30000ms exceeded.' },
      errors: [{ message: 'Test timeout of 30000ms exceeded.' }, { message: "locator.click: waiting for locator('#a')", location: { line: 3 } }] });
    assert.match(best.message, /locator\.click/);
  });

  it('strips ANSI colour codes', () => {
    assert.equal(stripAnsi('\x1b[31mred\x1b[39m text'), 'red text');
  });

  it('returns undefined when there are no errors', () => {
    assert.equal(pickBestError({}), undefined);
  });
});

describe('page snapshot lookup', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'selfheal-test-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const errorContext = '# Instructions\n\n- ignore this\n\n# Page snapshot\n\n```yaml\n- button "Sign in" [ref=e2]\n```\n\n# Test source\n';

  it('extracts the YAML from Playwright error-context markdown', () => {
    assert.equal(pageSnapshotFromErrorContext(errorContext), '- button "Sign in" [ref=e2]');
    assert.equal(pageSnapshotFromErrorContext('# Test info only'), null);
  });

  it('reads an error-context attachment from disk', () => {
    const file = path.join(tmp, 'error-context.md');
    writeFileSync(file, errorContext);
    const snap = findSnapshot({ attachments: [{ name: 'screenshot', path: 'x.png' }, { name: 'error-context', path: file }] }, tmp);
    assert.deepEqual(snap, { source: 'error-context', text: '- button "Sign in" [ref=e2]' });
  });

  it('prefers the optional fixture dom-snapshot (inline base64 body)', () => {
    const body = Buffer.from('- heading "Cart"').toString('base64');
    const snap = findSnapshot({ attachments: [{ name: 'dom-snapshot', body }, { name: 'error-context', path: 'nope.md' }] }, tmp);
    assert.deepEqual(snap, { source: 'dom-snapshot', text: '- heading "Cart"' });
  });

  it('degrades to no snapshot when nothing is attached or the file is missing', () => {
    assert.deepEqual(findSnapshot({ attachments: [] }, tmp), { source: null, text: null });
    assert.deepEqual(findSnapshot({ attachments: [{ name: 'error-context', path: path.join(tmp, 'gone.md') }] }, tmp),
      { source: null, text: null });
  });
});
