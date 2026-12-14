# The safety gates

The risk in a "self-healing" test tool is not failing to fix a test; it's "fixing" one by hiding a real
regression. Both gates are deterministic code that doesn't depend on the agent's judgement.

## Gate 1: is this failure selector-shaped? (`run`)

Runs on Playwright's own error text before any fix is attempted. Checked in this order:

| Category | Signal in the error | Eligible? |
|---|---|---|
| `strict_mode_violation` | `strict mode violation` | Yes: narrow the selector |
| `element_not_found` | `<element(s) not found>` or, on Playwright 1.6x, an `Error: element(s) not found` line (even inside `toHaveText`) | Yes |
| `assertion_mismatch` | a value matcher (`toHaveText`, `toHaveValue`, `toHaveCount`, `toHaveURL`, `toBe`, …) with `Expected` and `Received` | **No**: the locator worked; the value changed |
| `locator_timeout` | `locator.<action>: … timeout … exceeded`, or a structural matcher (`toBeVisible`, `toBeEnabled`, …) | Yes |
| `navigation_error` | `page.goto:`, `net::ERR_`, `ECONNREFUSED`, `ETIMEDOUT` | **No** |
| `unknown` | anything else | **No** (default-deny) |

After an edit, the re-run is classified again. If the failure is no longer selector-shaped (for example
the new locator found an element but the assertion now fails), the script reverts the edit and flags the test
for a human: the "fix" changed what the test checks.

## Gate 2: is this edit only a locator change? (`apply`)

Runs on every proposed edit before anything is written. The edit is rejected if:

- it adds or removes lines;
- it changes more than one line, or nothing at all;
- a changed line contains `expect(` (before or after);
- a changed line has no recognisable `page.`/`frame.` locator call, or the call spans several lines;
- anything on the line outside the locator call differs (e.g. `.click()` → `.dblclick()`).

Parens inside strings are handled: `getByRole('button', { name: 'Submit (confirm)' })` is measured correctly.

Also enforced by `apply`: the file must be inside the project root (no `../`, no absolute paths elsewhere), not
under `node_modules/`, `.git/` or `.selfheal/`; `oldString` must occur exactly once; and the test must currently
be `eligible` in the session (so a flagged test can't be edited).

## Attempts and reverts

- Each `run` after an `apply` is one verification attempt; the default limit is 3 (`--max-attempts`).
- When attempts run out, or Gate 1 flags the re-run, the script reverse-applies that test's edits, newest
  first. If a line was changed by someone else meanwhile, it says so instead of overwriting it.
- `revert "<id>"` / `revert --all` undo edits on request; `reset` forgets the session (edits stay).

## Known limits

- Gate 1 recognises Playwright's English error wording, tuned on real output (verified with Playwright 1.64).
  Unrecognised wording is treated as `unknown` and goes to a human: safe, but it may decline some real
  selector failures.
- Gate 2 lets only the first locator call on a line change. In a chain such as
  `page.getByRole('list').getByText('x')`, changing `getByRole('list')` is accepted; changing the later
  `getByText('x')` is rejected as "outside the locator call". Report those for a human.
- Locators built in variables (`const btn = '#save'`) can't be edited through Gate 2; report them to the user.
