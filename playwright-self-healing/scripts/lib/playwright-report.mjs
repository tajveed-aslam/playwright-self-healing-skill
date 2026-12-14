// Runs Playwright Test with the JSON reporter and turns the report into per-file results.
// Uses the Playwright already installed in the user's project; no network, no API key.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const MAX_SNAPSHOT_CHARS = 12_000;

export class InfraError extends Error {}

/** Path of the project's own Playwright CLI (resolved from the project root, not from this skill). */
export function resolvePlaywrightCli(root) {
  let pkgJsonPath;
  try {
    pkgJsonPath = createRequire(path.join(root, 'package.json')).resolve('@playwright/test/package.json');
  } catch {
    throw new InfraError(
      `@playwright/test is not installed in ${root}. Run this from your Playwright project's root (or pass --root), ` +
        'after `npm install`.'
    );
  }
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.playwright;
  if (!bin) throw new InfraError('Could not find the Playwright CLI in @playwright/test/package.json.');
  return { cli: path.join(path.dirname(pkgJsonPath), bin), version: pkg.version };
}

/**
 * Run `playwright test <target> --reporter=json` without a shell (argv array, so a hostile path can't inject).
 * Returns { report, snapshots } where snapshots maps attachment paths to their text, read before cleanup.
 */
export function runPlaywright(target, root) {
  const { cli, version } = resolvePlaywrightCli(root);
  const reportDir = mkdtempSync(path.join(tmpdir(), 'selfheal-'));
  const reportFile = path.join(reportDir, 'report.json');
  try {
    const proc = spawnSync(process.execPath, [cli, 'test', ...(target ? [target] : []), '--reporter=json'], {
      cwd: root,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile, FORCE_COLOR: '0' },
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (!existsSync(reportFile)) {
      const diagnostic = (proc.stderr || proc.stdout || `exit code ${proc.status}`).trim().slice(0, 2000);
      throw new InfraError(`Playwright did not produce a report (config error or no matching tests?): ${diagnostic}`);
    }
    return { report: JSON.parse(readFileSync(reportFile, 'utf-8')), playwrightVersion: version };
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text).replace(/\x1b\[[0-9;]*m/g, '');
}

// Playwright nests suites (file -> describe -> ...), so specs are collected recursively.
export function collectSpecs(suites) {
  const specs = [];
  for (const suite of suites ?? []) {
    specs.push(...(suite.specs ?? []));
    if (suite.suites?.length) specs.push(...collectSpecs(suite.suites));
  }
  return specs;
}

// result.error / errors[0] are often a generic wrapper ("Test timeout of 30000ms exceeded."); the diagnostic entry
// with the locator and call log usually carries a location. Prefer that, else the last (most specific) one.
export function pickBestError(result) {
  const candidates = [result.error, ...(result.errors ?? [])].filter(Boolean);
  if (candidates.length === 0) return undefined;
  return candidates.find((e) => e.location) ?? candidates[candidates.length - 1];
}

function isFailedResult(r) {
  return r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted';
}

/** Extract the YAML page snapshot from Playwright's error-context markdown (Playwright 1.5x+). */
export function pageSnapshotFromErrorContext(markdown) {
  const match = /#\s*Page snapshot\s*\n+```[a-z]*\n([\s\S]*?)\n```/i.exec(markdown ?? '');
  return match ? match[1] : null;
}

/**
 * The page snapshot captured when the test failed. Prefers a custom `dom-snapshot` attachment
 * (assets/selfheal-fixture.ts), then Playwright's automatic `error-context`. Never throws.
 */
export function findSnapshot(result, root) {
  const attachments = result.attachments ?? [];
  const read = (a) => {
    if (a.body) return Buffer.from(a.body, 'base64').toString('utf-8');
    if (a.path) return readFileSync(path.isAbsolute(a.path) ? a.path : path.resolve(root, a.path), 'utf-8');
    return null;
  };
  try {
    const custom = attachments.find((a) => a.name === 'dom-snapshot');
    if (custom) {
      const text = read(custom);
      if (text) return { source: 'dom-snapshot', text: truncate(text) };
    }
    const errorContext = attachments.find((a) => a.name === 'error-context');
    if (errorContext) {
      const yaml = pageSnapshotFromErrorContext(read(errorContext));
      if (yaml) return { source: 'error-context', text: truncate(yaml) };
    }
  } catch {
    // fall through: a missing attachment file just means no snapshot
  }
  return { source: null, text: null };
}

function truncate(text) {
  return text.length > MAX_SNAPSHOT_CHARS ? text.slice(0, MAX_SNAPSHOT_CHARS) + '\n… (snapshot truncated)' : text;
}

/**
 * Turn a Playwright JSON report into one entry per test, with paths relative to the project root.
 * Each test gets a stable id "<file> > <title>" (plus " [project]" when several projects ran it).
 * @returns {Array<{id, file, title, line, passed, flaky, errorMessage?, location?, _result?}>}
 */
export function interpretReport(report, root) {
  const rootDir = report?.config?.rootDir ?? root;
  const tests = [];

  for (const spec of collectSpecs(report?.suites)) {
    const file = toProjectPath(path.resolve(rootDir, spec.file), root);
    const multiProject = (spec.tests ?? []).length > 1;

    for (const test of spec.tests ?? []) {
      const results = test.results ?? [];
      const failed = results.find(isFailedResult);
      const unexpected = test.status ? test.status === 'unexpected' : Boolean(failed);
      const id = `${file} > ${spec.title}` + (multiProject && test.projectName ? ` [${test.projectName}]` : '');
      const entry = { id, file, title: spec.title, line: spec.line, passed: !(failed && unexpected),
        flaky: test.status === 'flaky' };

      if (!entry.passed) {
        const error = pickBestError(failed);
        entry.errorMessage = stripAnsi(error?.message ?? 'Test failed but no error message was captured in the report.');
        entry.location = error?.location
          ? { file: toProjectPath(error.location.file, root), line: error.location.line }
          : { file, line: spec.line };
        entry._result = failed;
      }
      tests.push(entry);
    }
  }

  // Disambiguate duplicate titles in one file (e.g. same test name in two describe blocks).
  const seen = new Map();
  for (const t of tests) seen.set(t.id, (seen.get(t.id) ?? 0) + 1);
  for (const t of tests) if (seen.get(t.id) > 1) t.id = `${t.file}:${t.line} > ${t.title}`;
  return tests;
}

export function toProjectPath(absOrRel, root) {
  const abs = path.isAbsolute(absOrRel) ? absOrRel : path.resolve(root, absOrRel);
  return path.relative(root, abs).split(path.sep).join('/');
}
