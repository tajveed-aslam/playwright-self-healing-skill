#!/usr/bin/env node
// Self-healing for Playwright tests, driven by your own AI agent.
// The agent diagnoses and proposes a locator fix; this script is the trust boundary around it:
//   run     runs the tests, classifies each failure (Gate 1) and shows the page snapshot at failure.
//           Re-running after a fix counts as a verification attempt (max 3); a failed heal is reverted.
//   apply   applies ONE proposed edit, only if it changes a single Playwright locator call (Gate 2).
//   report  writes a Markdown summary of the session.   revert / status / reset: housekeeping.
// No network access, no API key, no npm dependencies (it uses the Playwright already in your project).
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyFailure, validateDiff } from './lib/guardrails.mjs';
import { InfraError, findSnapshot, interpretReport, runPlaywright, toProjectPath } from './lib/playwright-report.mjs';

const DEFAULT_MAX_ATTEMPTS = 3;
const EXIT = { OK: 0, REJECTED: 1, USAGE: 2, HEALABLE: 10, HUMAN: 20 };
const MAX_ERROR_LINES = 22;

class UsageError extends Error {}

// ------------------------------------------------------------------------------------------ helpers

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [key, inline] = a.slice(2).split('=', 2);
      if (inline !== undefined) args[key] = inline;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) args[key] = argv[++i];
      else args[key] = true;
    } else args._.push(a);
  }
  return args;
}

/** Resolve a user/agent-supplied path and refuse anything outside the project root. */
export function resolveWithinRoot(root, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) throw new UsageError('A path is required.');
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(root, relPath);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new UsageError(`Path "${relPath}" resolves outside the project root and is not allowed.`);
  }
  return resolved;
}

const now = () => new Date().toISOString();
const stateDir = (root) => path.join(root, '.selfheal');
const sessionFile = (root) => path.join(stateDir(root), 'session.json');

function loadSession(root) {
  const file = sessionFile(root);
  if (!existsSync(file)) return { version: 1, tests: {} };
  return JSON.parse(readFileSync(file, 'utf-8'));
}

function saveSession(root, session) {
  mkdirSync(stateDir(root), { recursive: true });
  const gitignore = path.join(stateDir(root), '.gitignore');
  if (!existsSync(gitignore)) writeFileSync(gitignore, '*\n'); // keep session files out of the user's commits
  writeFileSync(sessionFile(root), JSON.stringify(session, null, 2) + '\n');
}

function trimError(message) {
  const lines = message.split('\n');
  return lines.length > MAX_ERROR_LINES ? [...lines.slice(0, MAX_ERROR_LINES), '…'].join('\n') : message;
}

const indent = (text, pad = '    ') => text.split('\n').map((l) => pad + l).join('\n');

// Files on Windows are often CRLF; the agent writes LF. Match and replace in the file's own line endings.
function toFileEol(text, contents) {
  return contents.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text;
}

function countOccurrences(haystack, needle) {
  return needle ? haystack.split(needle).length - 1 : 0;
}

/** Undo an entry's edits by reverse-applying them (newest first). Returns notes for anything it couldn't undo. */
function revertEdits(root, entry) {
  const notes = [];
  for (const edit of [...(entry.edits ?? [])].reverse()) {
    if (edit.reverted) continue;
    const abs = resolveWithinRoot(root, edit.file);
    const contents = existsSync(abs) ? readFileSync(abs, 'utf-8') : '';
    const current = toFileEol(edit.newString, contents);
    if (countOccurrences(contents, current) === 1) {
      writeFileSync(abs, contents.replace(current, () => toFileEol(edit.oldString, contents)));
      edit.reverted = true;
    } else {
      notes.push(`Could not revert the edit in ${edit.file} automatically (the line changed since); restore it by hand.`);
    }
  }
  return notes;
}

// ---------------------------------------------------------------------------------------------- run

function nextStep(entry) {
  switch (entry.status) {
    case 'eligible':
      return entry.attempts === 0
        ? 'Read the test (and any page object it uses), compare the locator with the page snapshot, write ONE edit to .selfheal/edit.json and run `apply`.'
        : `Attempt ${entry.attempts}/${entry.maxAttempts} did not fix it. Re-check the snapshot and try a different locator.`;
    case 'flagged_for_human':
      return 'Do NOT edit this test. Report it to the user as a likely product change or non-selector failure.';
    case 'gave_up':
      return 'Gave up; all edits for this test were reverted. Report it to the user. (`reset` to start over.)';
    case 'healed':
      return 'Healed and verified by a passing re-run.';
    default:
      return '';
  }
}

function cmdRun(root, args) {
  const target = args._[1] ?? '.';
  const abs = resolveWithinRoot(root, target);
  if (!existsSync(abs)) throw new UsageError(`"${target}" does not exist.`);
  const maxAttempts = Number(args['max-attempts'] ?? DEFAULT_MAX_ATTEMPTS);
  const relTarget = toProjectPath(abs, root) || '.';

  const { report, playwrightVersion } = runPlaywright(relTarget === '.' ? '' : relTarget, root);
  const tests = interpretReport(report, root);
  if (tests.length === 0) throw new UsageError(`Playwright found no tests for "${target}".`);

  const session = loadSession(root);
  const results = [];

  for (const t of tests) {
    let entry = session.tests[t.id];

    if (t.passed) {
      if (entry?.pendingVerification) {
        entry.attempts++;
        entry.pendingVerification = false;
        entry.status = 'healed';
        entry.history.push({ at: now(), event: 'verified', attempt: entry.attempts, passed: true });
      } else if (entry?.status === 'eligible') {
        // Passing without an edit of its own: another fix (e.g. a shared page object, or the same file under
        // another browser project) resolved it.
        entry.status = 'healed';
        entry.history.push({ at: now(), event: 'passed', note: 'resolved by another fix' });
      }
      results.push({ id: t.id, passed: true, flaky: t.flaky, status: entry?.status ?? 'passing' });
      continue;
    }

    const classification = classifyFailure({ errorMessage: t.errorMessage });
    const failure = { errorMessage: t.errorMessage, location: t.location };
    const snapshot = findSnapshot(t._result, root);

    if (!entry || entry.status === 'healed' || entry.status === 'reverted') {
      // A new failure: Gate 1 decides whether it may be healed at all.
      entry = session.tests[t.id] = {
        file: t.file,
        title: t.title,
        status: classification.eligible ? 'eligible' : 'flagged_for_human',
        category: classification.category,
        reason: classification.reason,
        attempts: 0,
        maxAttempts,
        pendingVerification: false,
        firstFailure: { ...failure, errorMessage: trimError(failure.errorMessage) },
        edits: [],
        history: [{ at: now(), event: 'classified', category: classification.category, eligible: classification.eligible }],
      };
    } else if (entry.pendingVerification) {
      // Re-run after a fix: this is a verification attempt.
      entry.attempts++;
      entry.pendingVerification = false;
      entry.history.push({ at: now(), event: 'verified', attempt: entry.attempts, passed: false, category: classification.category });
      if (!classification.eligible) {
        entry.status = 'flagged_for_human';
        entry.reason = `After the fix the failure became "${classification.category}": ${classification.reason} The edits were reverted.`;
        entry.notes = revertEdits(root, entry);
        entry.history.push({ at: now(), event: 'reverted', why: 'failure no longer selector-shaped' });
      } else if (entry.attempts >= entry.maxAttempts) {
        entry.status = 'gave_up';
        entry.reason = `Still failing after ${entry.attempts} verified attempts.`;
        entry.notes = revertEdits(root, entry);
        entry.history.push({ at: now(), event: 'reverted', why: 'attempts exhausted' });
      }
    }
    entry.lastFailure = { ...failure, errorMessage: trimError(failure.errorMessage) };

    results.push({
      id: t.id,
      passed: false,
      status: entry.status,
      category: classification.category,
      eligible: classification.eligible,
      reason: entry.status === 'eligible' ? classification.reason : entry.reason,
      attempts: entry.attempts,
      maxAttempts: entry.maxAttempts,
      location: t.location,
      errorMessage: trimError(t.errorMessage),
      snapshot: entry.status === 'eligible' ? snapshot : { source: null, text: null },
      notes: entry.notes,
      next: nextStep(entry),
    });
  }

  saveSession(root, session);
  writeFileSync(path.join(stateDir(root), 'last-run.json'),
    JSON.stringify({ target: relTarget, playwrightVersion, results }, null, 2) + '\n');

  const failed = results.filter((r) => !r.passed);
  const healable = failed.filter((r) => r.status === 'eligible');
  const exit = failed.length === 0 ? EXIT.OK : healable.length ? EXIT.HEALABLE : EXIT.HUMAN;

  if (args.json) {
    console.log(JSON.stringify({ target: relTarget, playwrightVersion, exit, results }, null, 2));
    return exit;
  }

  const healed = results.filter((r) => r.passed && r.status === 'healed');
  console.log(`Ran ${relTarget} with Playwright ${playwrightVersion}: ${failed.length} failed, ` +
    `${results.length - failed.length} passed${healed.length ? ` (${healed.length} healed)` : ''}`);
  for (const r of healed) console.log(`\n✓ ${r.id}\n  Healed: the fix is verified by this passing run.`);
  for (const r of failed) {
    const where = r.location ? `   (${r.location.file}:${r.location.line})` : '';
    console.log(`\n✗ ${r.id}${where}`);
    console.log(`  Gate 1: ${r.category} — ${r.eligible ? 'eligible' : 'NOT eligible'}. ${r.reason}`);
    console.log('  Error:\n' + indent(r.errorMessage));
    if (r.status === 'eligible') {
      console.log(r.snapshot.text
        ? `  Page snapshot at failure (${r.snapshot.source}):\n` + indent(r.snapshot.text)
        : '  Page snapshot: not available (older Playwright without assets/selfheal-fixture.ts); read the app code instead.');
    }
    for (const note of r.notes ?? []) console.log(`  ! ${note}`);
    console.log(`  Status: ${r.status} · attempt ${r.attempts}/${r.maxAttempts}`);
    console.log(`  Next: ${r.next}`);
  }
  const verdict = { [EXIT.OK]: 'all tests passed', [EXIT.HEALABLE]: 'at least one failure can be healed',
    [EXIT.HUMAN]: 'no failure is eligible for healing; report to the user' }[exit];
  console.log(`\nExit ${exit}: ${verdict}.`);
  return exit;
}

// -------------------------------------------------------------------------------------------- apply

function cmdApply(root, args) {
  const editPath = args.edit ?? path.join('.selfheal', 'edit.json');
  const editAbs = resolveWithinRoot(root, editPath);
  if (!existsSync(editAbs)) throw new UsageError(`Edit file "${editPath}" not found. Write {"test","file","oldString","newString"} there first.`);
  let edit;
  try {
    edit = JSON.parse(readFileSync(editAbs, 'utf-8'));
  } catch (err) {
    throw new UsageError(`Edit file is not valid JSON: ${err.message}`);
  }
  for (const key of ['file', 'oldString', 'newString']) {
    if (typeof edit[key] !== 'string') throw new UsageError(`Edit is missing "${key}" (string).`);
  }

  const session = loadSession(root);
  const eligible = Object.entries(session.tests).filter(([, e]) => e.status === 'eligible');
  const testId = edit.test ?? (eligible.length === 1 ? eligible[0][0] : undefined);
  const reject = (reason) => {
    console.log(args.json ? JSON.stringify({ applied: false, test: testId, reason }, null, 2) : `REJECTED: ${reason}`);
    return EXIT.REJECTED;
  };

  if (!testId) return reject('Say which failing test this edit heals: add "test": "<id from `run`>" to the edit.');
  const entry = session.tests[testId];
  if (!entry) return reject(`No failing test "${testId}" in this session. Run \`run <test file>\` first.`);
  if (entry.status !== 'eligible') {
    return reject(`"${testId}" is ${entry.status.replace(/_/g, ' ')}; Gate 1 does not allow an automatic fix for it.`);
  }

  // Gate 2: runs before anything touches the disk.
  const oldString = edit.oldString.replace(/\r\n/g, '\n');
  const newString = edit.newString.replace(/\r\n/g, '\n');
  const gate2 = validateDiff({ oldString, newString });
  if (gate2.rejected) {
    entry.history.push({ at: now(), event: 'rejected', file: edit.file, reason: gate2.reason });
    saveSession(root, session);
    return reject(`Gate 2: ${gate2.reason}`);
  }

  const fileAbs = resolveWithinRoot(root, edit.file);
  const rel = toProjectPath(fileAbs, root);
  if (/(^|\/)(node_modules|\.selfheal|\.git)\//.test(rel + '/')) return reject(`Editing "${rel}" is not allowed.`);
  if (!existsSync(fileAbs) || !statSync(fileAbs).isFile()) return reject(`File "${rel}" does not exist.`);

  const contents = readFileSync(fileAbs, 'utf-8');
  const oldInFile = toFileEol(oldString, contents);
  const occurrences = countOccurrences(contents, oldInFile);
  if (occurrences === 0) return reject(`oldString was not found in "${rel}". Re-read the file and copy the exact current text.`);
  if (occurrences > 1) return reject(`oldString appears ${occurrences} times in "${rel}"; include more of the line to make it unique.`);

  const before = contents.slice(0, contents.indexOf(oldInFile));
  const line = before.split('\n').length + oldString.split('\n').findIndex((l, i) => l !== newString.split('\n')[i]);
  writeFileSync(fileAbs, contents.replace(oldInFile, () => toFileEol(newString, contents)));

  const changedOld = oldString.split('\n').find((l, i) => l !== newString.split('\n')[i]).trim();
  const changedNew = newString.split('\n').find((l, i) => l !== oldString.split('\n')[i]).trim();
  entry.edits.push({ file: rel, line, oldString, newString, at: now() });
  entry.pendingVerification = true;
  entry.history.push({ at: now(), event: 'applied', file: rel, line });
  saveSession(root, session);

  const result = { applied: true, test: testId, file: rel, line, removed: changedOld, added: changedNew,
    next: `Run \`run ${entry.file}\` to verify (attempt ${entry.attempts + 1}/${entry.maxAttempts}).` };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Gate 2: passed (single locator change). Applied to ${rel}:${line}`);
    console.log(`  - ${changedOld}\n  + ${changedNew}`);
    console.log(`Next: ${result.next}`);
  }
  return EXIT.OK;
}

// ------------------------------------------------------------------------------- report / housekeeping

const STATUS_LABEL = {
  healed: '✅ Healed', eligible: '⏳ In progress', flagged_for_human: '🧑 Needs a human',
  gave_up: '⛔ Gave up (reverted)', reverted: '↩ Reverted',
};

export function renderReport(session, generatedAt = now()) {
  const entries = Object.entries(session.tests);
  const lines = ['# Self-healing report', '', `_Generated ${generatedAt}_`, ''];
  if (entries.length === 0) return lines.concat('No failing tests were recorded in this session.', '').join('\n');

  const count = (s) => entries.filter(([, e]) => e.status === s).length;
  lines.push(`${count('healed')} healed · ${count('flagged_for_human')} need a human · ${count('gave_up')} gave up` +
    (count('eligible') ? ` · ${count('eligible')} in progress` : ''), '');
  lines.push('| Test | Outcome | Failure type | Attempts |', '|---|---|---|---|');
  for (const [id, e] of entries) {
    lines.push(`| ${id.replace(/\|/g, '\\|')} | ${STATUS_LABEL[e.status] ?? e.status} | \`${e.category}\` | ` +
      `${e.attempts ? `${e.attempts}/${e.maxAttempts}` : '—'} |`);
  }

  for (const [id, e] of entries) {
    lines.push('', `## ${STATUS_LABEL[e.status] ?? e.status}: ${id}`, '');
    lines.push(`**Failure type:** \`${e.category}\`. ${e.status === 'eligible' || e.status === 'healed' ? '' : e.reason}`.trim());
    const applied = e.edits.filter((x) => !x.reverted || e.status !== 'healed');
    if (e.status === 'healed') {
      if (applied.length === 0) lines.push('', 'Passed after another fix in this session (no edit of its own).');
      for (const x of applied) {
        lines.push('', `**Fix** in \`${x.file}:${x.line}\`, verified by a passing re-run (attempt ${e.attempts} of ${e.maxAttempts}):`,
          '', '```diff', ...diffLines(x), '```');
      }
    } else {
      if (applied.length) {
        lines.push('', 'Edits tried (all reverted):', '', '```diff', ...applied.flatMap(diffLines), '```');
      }
      lines.push('', 'Error:', '', '```', (e.lastFailure ?? e.firstFailure).errorMessage.split('\n').slice(0, 10).join('\n'), '```');
    }
    for (const note of e.notes ?? []) lines.push('', `⚠ ${note}`);
  }
  return lines.join('\n') + '\n';
}

function diffLines(edit) {
  const o = edit.oldString.split('\n');
  const n = edit.newString.split('\n');
  return o.flatMap((l, i) => (l === n[i] ? [] : [`- ${l.trim()}`, `+ ${n[i].trim()}`]));
}

function cmdReport(root, args) {
  const session = loadSession(root);
  const out = args.out ?? path.join('.selfheal', 'report.md');
  const outAbs = resolveWithinRoot(root, out);
  mkdirSync(path.dirname(outAbs), { recursive: true });
  const markdown = renderReport(session);
  writeFileSync(outAbs, markdown);
  console.log(markdown);
  console.log(`(written to ${toProjectPath(outAbs, root)})`);
  return EXIT.OK;
}

function cmdRevert(root, args) {
  const session = loadSession(root);
  const ids = args.all ? Object.keys(session.tests) : [args._[1]];
  if (!ids[0]) throw new UsageError('Usage: revert "<test id>"  or  revert --all');
  for (const id of ids) {
    const entry = session.tests[id];
    if (!entry) throw new UsageError(`No test "${id}" in this session.`);
    const notes = revertEdits(root, entry);
    entry.status = 'reverted';
    entry.pendingVerification = false;
    entry.history.push({ at: now(), event: 'reverted', why: 'requested' });
    console.log(`Reverted ${id}.` + (notes.length ? ' ' + notes.join(' ') : ''));
  }
  saveSession(root, session);
  return EXIT.OK;
}

function cmdStatus(root) {
  const session = loadSession(root);
  const rows = Object.entries(session.tests).map(([id, e]) =>
    `${(STATUS_LABEL[e.status] ?? e.status).padEnd(22)} ${e.attempts}/${e.maxAttempts}  ${e.category.padEnd(22)} ${id}` +
    (e.pendingVerification ? '  (edit applied, not verified yet)' : ''));
  console.log(rows.length ? rows.join('\n') : 'No session yet. Start with `run <test file or folder>`.');
  return EXIT.OK;
}

function cmdReset(root) {
  rmSync(sessionFile(root), { force: true });
  console.log('Session cleared. Applied edits were NOT reverted (use `revert` first if you want that).');
  return EXIT.OK;
}

const USAGE = `Usage (from your Playwright project root, or pass --root <dir>):
  node selfheal.mjs run [test file or folder] [--max-attempts 3] [--json]
  node selfheal.mjs apply [--edit .selfheal/edit.json] [--json]
  node selfheal.mjs report [--out .selfheal/report.md]
  node selfheal.mjs status | revert "<test id>" | revert --all | reset`;

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const root = path.resolve(args.root ?? process.cwd());
  try {
    switch (args._[0]) {
      case 'run': return cmdRun(root, args);
      case 'apply': return cmdApply(root, args);
      case 'report': return cmdReport(root, args);
      case 'revert': return cmdRevert(root, args);
      case 'status': return cmdStatus(root);
      case 'reset': return cmdReset(root);
      default:
        console.log(USAGE);
        return args._[0] ? EXIT.USAGE : EXIT.OK;
    }
  } catch (err) {
    if (err instanceof UsageError || err instanceof InfraError) {
      console.error(`ERROR: ${err.message}`);
      return EXIT.USAGE;
    }
    throw err;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
