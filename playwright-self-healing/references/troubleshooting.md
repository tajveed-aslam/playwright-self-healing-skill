# Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| `ERROR: @playwright/test is not installed in …` | Not in the project root, or `npm install` not run | `cd` to the folder with `playwright.config.*` and `package.json`, or pass `--root <dir>` |
| `Playwright did not produce a report` | Config error, no tests matched, or browsers missing | Run `npx playwright test <file>` once to see the real error; `npx playwright install` for browsers |
| `Page snapshot: not available` | Older Playwright without automatic error context | Upgrade Playwright, or adopt `assets/selfheal-fixture.ts`; otherwise read the app source |
| A stale selector takes 30 s to fail | Default test timeout | Normal. Projects with `actionTimeout` set fail faster |
| `oldString was not found` | The line differs (indentation, quotes) | Re-read the file and copy the exact line, including leading spaces |
| `oldString appears N times` | Same line occurs more than once | Include the line before or after it in both `oldString` and `newString` |
| `Gate 2: … outside the locator call` | You changed the action or arguments too | Change only the `page.locator(...)`/`getBy…(...)` part |
| `REJECTED: … flagged for human` | Gate 1 decided it isn't a selector problem | Don't edit it. Report the error to the user |
| Test passes on a retry | Flaky, not stale | Healing won't help; tell the user it's flaky |
| Several projects (chromium, firefox) | Each project's result is a separate test id | Heal one id; the edit fixes the file for all projects |
| Locator in a variable or constant | Gate 2 needs a `page.`/`frame.` call | Report it; suggest the change for a human to make |

## Privacy

The page snapshot can contain whatever the test typed, including test credentials. It stays on the machine (in
`.selfheal/last-run.json`); don't paste it into other tools or services. The script makes no network calls.
