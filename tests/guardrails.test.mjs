// Gate 1 and Gate 2. Cases ported one-for-one from the original Self-Healing Test Agent, plus the skill's additions.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyFailure, validateDiff } from '../playwright-self-healing/scripts/lib/guardrails.mjs';

const cls = (lines) => classifyFailure({ errorMessage: [].concat(lines).join('\n') });

describe('Gate 1: classifyFailure', () => {
  it('flags strict mode violations as eligible', () => {
    const r = cls([
      "locator.click: Error: strict mode violation: locator('button') resolved to 3 elements:",
      "    1) <button class=\"btn\">Submit</button> aka getByRole('button', { name: 'Submit' })",
    ]);
    assert.equal(r.eligible, true);
    assert.equal(r.category, 'strict_mode_violation');
  });

  it('flags a zero-match structural assertion as eligible (element_not_found)', () => {
    const r = cls(['Error: expect(locator).toBeVisible() failed', '', "Locator: locator('#welcome-banner')",
      'Expected: visible', 'Received: <element(s) not found>', 'Timeout: 5000ms']);
    assert.deepEqual([r.eligible, r.category], [true, 'element_not_found']);
  });

  it('flags a zero-match toHaveText as eligible, not as an assertion mismatch', () => {
    const r = cls(['Error: expect(locator).toHaveText(expected) failed', '', "Locator: locator('#welcome-banner')",
      'Expected string: "Welcome back!"', 'Received: <element(s) not found>', 'Timeout: 5000ms']);
    assert.deepEqual([r.eligible, r.category], [true, 'element_not_found']);
  });

  it('flags the Playwright 1.64 zero-match wording ("Error: element(s) not found") as eligible', () => {
    // Verbatim from a real Playwright 1.64 run.
    const r = cls(['Error: expect(locator).toHaveText(expected) failed', '', "Locator: locator('#price')",
      'Expected: "$5.00"', 'Timeout: 1500ms', 'Error: element(s) not found', '', 'Call log:',
      '  - Expect "toHaveText" locator(\'#price\') with timeout 1500ms', "  - waiting for locator('#price')"]);
    assert.deepEqual([r.eligible, r.category], [true, 'element_not_found']);
  });

  it('flags a real value mismatch as ineligible (assertion_mismatch)', () => {
    const r = cls(['Error: expect(locator).toHaveText(expected) failed', '', "Locator: locator('#welcome-banner')",
      'Expected string: "Welcome back!"', 'Received string: "Welcome, Guest"', 'Timeout: 5000ms']);
    assert.deepEqual([r.eligible, r.category], [false, 'assertion_mismatch']);
  });

  it('flags a plain action timeout as eligible (locator_timeout)', () => {
    const r = cls(['locator.click: Error: Timeout 30000ms exceeded.', 'Call log:', "  - waiting for locator('#submit-btn')"]);
    assert.deepEqual([r.eligible, r.category], [true, 'locator_timeout']);
  });

  it('flags an overall test timeout wrapping a hung locator as eligible', () => {
    const r = cls(['Error: locator.click: Test timeout of 30000ms exceeded.', 'Call log:', "  - waiting for locator('#submit-btn')"]);
    assert.deepEqual([r.eligible, r.category], [true, 'locator_timeout']);
  });

  it('recognises the TimeoutError wording of Playwright 1.64', () => {
    const r = cls(['TimeoutError: locator.click: Timeout 3000ms exceeded.', 'Call log:', "  - waiting for locator('#login-button')"]);
    assert.deepEqual([r.eligible, r.category], [true, 'locator_timeout']);
  });

  it('flags a navigation failure as ineligible (navigation_error)', () => {
    const r = cls('page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/');
    assert.deepEqual([r.eligible, r.category], [false, 'navigation_error']);
  });

  it('defaults unrecognized errors to ineligible (unknown)', () => {
    const r = cls('ReferenceError: fooBar is not defined');
    assert.deepEqual([r.eligible, r.category], [false, 'unknown']);
  });

  it('every result has a human-readable reason', () => {
    for (const msg of ['strict mode violation', 'x', 'page.goto: net::ERR_X']) assert.ok(cls(msg).reason.length > 20);
  });
});

const diff = (oldString, newString) => validateDiff({ oldString, newString });

describe('Gate 2: validateDiff', () => {
  it('accepts a single-line locator string swap', () => {
    assert.deepEqual(diff("await page.locator('#old-id').click();", "await page.locator('#new-id').click();"), { rejected: false });
  });

  it('accepts swapping locator strategy entirely (locator -> getByRole)', () => {
    assert.equal(diff("await page.locator('#submit-btn').click();",
      "await page.getByRole('button', { name: 'Submit' }).click();").rejected, false);
  });

  it('accepts a getByRole call whose options contain parens', () => {
    assert.equal(diff("await page.getByRole('button', { name: 'Submit (confirm)' }).click();",
      "await page.getByRole('button', { name: 'Confirm (final)' }).click();").rejected, false);
  });

  it('accepts an edit with unchanged context lines around the changed one', () => {
    assert.equal(diff("const a = 1;\nawait page.locator('#a').click();", "const a = 1;\nawait page.getByTestId('a').click();").rejected, false);
  });

  it('accepts frame locators', () => {
    assert.equal(diff("await frame.locator('#a').fill('x');", "await frame.getByLabel('Name').fill('x');").rejected, false);
  });

  it('rejects an edit that adds or removes lines', () => {
    assert.equal(diff("await page.locator('#old-id').click();",
      "await page.locator('#new-id').click();\nawait page.waitForTimeout(500);").rejected, true);
  });

  it('rejects an edit touching expect(...)', () => {
    assert.match(diff("await expect(page.locator('#old-id')).toBeVisible();",
      "await expect(page.locator('#new-id')).toBeHidden();").reason, /expect/);
  });

  it('rejects an edit that changes text outside the locator call', () => {
    assert.match(diff("await page.locator('#old-id').click();", "await page.locator('#new-id').dblclick();").reason,
      /outside the locator/);
  });

  it('rejects a changed line with no recognizable locator call', () => {
    assert.equal(diff('const timeout = 5000;', 'const timeout = 10000;').rejected, true);
  });

  it('rejects changing two locator lines in one edit (one fix at a time)', () => {
    assert.match(diff("await page.locator('#a').click();\nawait page.locator('#b').click();",
      "await page.getByTestId('a').click();\nawait page.getByTestId('b').click();").reason, /2 lines/);
  });

  it('rejects a no-op edit', () => {
    assert.match(diff("await page.locator('#a').click();", "await page.locator('#a').click();").reason, /identical/);
  });

  it('rejects changing a later call in a locator chain', () => {
    assert.equal(diff("await page.getByRole('list').getByText('Old').click();",
      "await page.getByRole('list').getByText('New').click();").rejected, true);
  });
});
