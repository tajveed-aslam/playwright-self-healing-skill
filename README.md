# Self-Healing Test Agent: a Playwright agent skill

**Fix Playwright tests broken by stale selectors, without letting an AI "fix" a real bug away.** Your AI agent
diagnoses the failure and proposes the new locator; a small local script is the safety boundary around it:

- 🚦 **Gate 1:** only selector-shaped failures (locator timeouts, `element(s) not found`, strict-mode violations)
  may be healed. Value mismatches, navigation errors and anything unrecognised go to a human, untouched.
- 🔒 **Gate 2:** every edit is applied by the script, and only if it changes a single Playwright locator call on one
  line. Edits touching `expect(...)`, adding lines or changing the action are rejected with a reason.
- 🔁 **Verified or reverted:** the test is re-run after each fix (max 3 attempts). If it still fails, or the failure
  turns into a value mismatch, the edits are reverted automatically.
- 📸 **Sees the page:** shows the agent Playwright's accessibility snapshot from the moment the test failed.
- 📝 **Report:** a Markdown summary of what was healed (with the diff) and what needs a human, and why.

**No API key. No external service. No npm dependencies.** The reasoning is done by the agent you already use, and
the script uses the Playwright already installed in your project.

**▶ Demo video:** [`dist/playwright-self-healing-demo.mp4`](dist/playwright-self-healing-demo.mp4) replays a real run
on the bundled demo project.

## Example

On the bundled fictional "Example Shop" project, where a redesign renamed the sign-in button and a price changed:

```
✗ tests/login.spec.ts > user can sign in   (tests/login.spec.ts:30)
  Gate 1: locator_timeout — eligible. Action or structural assertion timed out waiting for the locator ...
  Page snapshot at failure (error-context):
    - button "Sign in" [ref=e8]

✗ tests/cart.spec.ts > cart total adds up the items   (tests/cart.spec.ts:17)
  Gate 1: assertion_mismatch — NOT eligible. The locator resolved and returned a real value ...
```

The agent proposes `page.getByRole('button', { name: 'Sign in' })`, the script applies it and re-runs the test, and
the report reads:

| Test | Outcome | Failure type | Attempts |
|---|---|---|---|
| tests/cart.spec.ts > cart total adds up the items | 🧑 Needs a human | `assertion_mismatch` | — |
| tests/login.spec.ts > user can sign in | ✅ Healed | `locator_timeout` | 1/3 |

Full report: [`playwright-self-healing/assets/example-report.md`](playwright-self-healing/assets/example-report.md).

## Install

The skill is the [`playwright-self-healing/`](playwright-self-healing/) folder (its `SKILL.md` follows the open
Agent Skills format).

- **From a marketplace:** install `dist/playwright-self-healing.zip`; `SKILL.md` sits at the root of the zip.
- **Claude Code:** copy the folder to `~/.claude/skills/playwright-self-healing/` (all projects) or
  `.claude/skills/playwright-self-healing/` (one project).
- **Other agents that support SKILL.md:** put the folder in that agent's skills directory.

Then, in your Playwright project, ask: *"Some Playwright tests broke after the redesign. Can you heal them?"*

## Requirements

Everything that runs locally:

| What | Needed for | Notes |
|---|---|---|
| Node.js 18+ | `scripts/selfheal.mjs` | No npm packages of its own. |
| Your project's `@playwright/test` + browsers | Running your tests | Already there in any Playwright project. |
| An agent that can run shell commands | Running the script | The script, not the agent, writes the fixes. |

Nothing else: no API key, no network calls from the script (a test enforces it), no model downloads. State lives
in `.selfheal/` inside your project, which gitignores itself.

## How it works

```
 your agent ──► selfheal.mjs run      runs Playwright (JSON reporter), Gate 1 classifies each failure,
                                       shows the page snapshot at failure
 your agent ──► .selfheal/edit.json   one proposed locator change
 your agent ──► selfheal.mjs apply    Gate 2 validates it, then writes it (the agent never edits tests itself)
 your agent ──► selfheal.mjs run      re-run = verification attempt (max 3); failure → auto-revert + human
 your agent ──► selfheal.mjs report   Markdown summary
```

## What's in the skill

```
playwright-self-healing/
├── SKILL.md                       steps, output format, example, safety rules
├── scripts/
│   ├── selfheal.mjs               run / apply / report / revert / status / reset
│   └── lib/
│       ├── guardrails.mjs         Gate 1 (classifyFailure) and Gate 2 (validateDiff)
│       └── playwright-report.mjs  runs Playwright, parses its JSON report, finds the page snapshot
├── references/
│   ├── locator-strategy.md        how to pick a robust replacement locator
│   ├── safety-gates.md            exactly what each gate allows, and known limits
│   └── troubleshooting.md
└── assets/
    ├── demo-project/              fictional "Example Shop" Playwright project to try it on
    ├── selfheal-fixture.ts        optional: page snapshots on older Playwright versions
    └── example-report.md          the report from a real run on the demo project
```

## Development

```bash
npm install                          # dev only: @playwright/test for the end-to-end tests
npx playwright install chromium
npm test                             # 61 tests: gates, report parsing, apply rules, real Playwright e2e, packaging
node tools/check-secrets.mjs         # scan the repo for keys, tokens and .env files
node tools/build-zip.mjs             # validate SKILL.md, scan, build dist/playwright-self-healing.zip
node tools/demo/capture-run.mjs      # real run from the zip -> demo data + assets/example-report.md
```

The demo video is generated, not screen-recorded: `tools/demo/render.js` replays `demo-data.json` through
`demo.html` frame by frame with Playwright and encodes it with ffmpeg (see the file header).

This skill grew out of the [Self-Healing Test Agent](https://github.com/tajveed-aslam/Self-healing-test-agent),
which runs the same gates around a Gemini tool-calling loop. The skill moves the reasoning to your own agent, keeps
the gates as local code, and adds automatic page snapshots, verification attempts with auto-revert, and reports.

## License

[MIT](LICENSE)
