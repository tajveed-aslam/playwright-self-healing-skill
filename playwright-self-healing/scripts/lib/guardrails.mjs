// The two deterministic safety gates. Neither trusts the agent's own judgement:
//   Gate 1 (classifyFailure) decides whether a failure is selector-shaped at all, BEFORE any fix is attempted.
//   Gate 2 (validateDiff) checks every proposed edit and only allows a change to one Playwright locator call.

// Matchers that compare a *value* the locator returned against an expected value. A failure here means the
// locator resolved fine and returned real content that doesn't match: a product question, not a selector one.
const VALUE_ASSERTION_MATCHERS =
  /\b(toHaveText|toContainText|toHaveValue|toHaveValues|toHaveAttribute|toHaveCSS|toHaveCount|toHaveTitle|toHaveURL|toBe|toEqual|toContain)\(/;

// Matchers that assert structural/presence state. If the locator resolves to zero elements, that's a
// stale-selector symptom whichever of these was used.
const STRUCTURAL_ASSERTION_MATCHERS =
  /\b(toBeVisible|toBeHidden|toBeAttached|toBeEnabled|toBeDisabled|toBeChecked|toBeEditable|toBeEmpty|toBeFocused|toBeInViewport)\(/;

/**
 * Gate 1. @param {{errorMessage: string}} failure
 * @returns {{eligible: boolean, category: string, reason: string}}
 */
export function classifyFailure(failure) {
  const msg = failure.errorMessage ?? '';

  // Playwright's own literal wording: the most specific, most confident signal.
  if (/strict mode violation/i.test(msg)) {
    return {
      eligible: true,
      category: 'strict_mode_violation',
      reason: 'Locator matched multiple elements — narrowing the selector is a safe fix.',
    };
  }

  // Printed by expect when a locator resolved to zero elements. Checked before the value-assertion check,
  // because the same matcher (e.g. toHaveText) appears in both a zero-match and a value-mismatch failure.
  // Older Playwright: "Received: <element(s) not found>"; 1.6x: a separate "Error: element(s) not found" line.
  if (/<element\(s\) not found>/i.test(msg) || /^\s*Error: element\(s\) not found\s*$/im.test(msg)) {
    return {
      eligible: true,
      category: 'element_not_found',
      reason: 'Locator resolved to zero elements — classic symptom of a stale selector.',
    };
  }

  if (VALUE_ASSERTION_MATCHERS.test(msg) && /\bexpected\b/i.test(msg) && /\breceived\b/i.test(msg)) {
    return {
      eligible: false,
      category: 'assertion_mismatch',
      reason:
        'The locator resolved and returned a real value that differs from expected — likely a product change, not a selector problem.',
    };
  }

  // Matches both "locator.click: Timeout 5000ms exceeded." and "locator.click: Test timeout of 30000ms exceeded."
  if (/locator\.\w+:[\s\S]*?timeout[\s\S]*?exceeded/i.test(msg) || STRUCTURAL_ASSERTION_MATCHERS.test(msg)) {
    return {
      eligible: true,
      category: 'locator_timeout',
      reason: 'Action or structural assertion timed out waiting for the locator — consistent with a stale selector.',
    };
  }

  if (/page\.goto:|net::ERR_|ECONNREFUSED|ETIMEDOUT/.test(msg)) {
    return {
      eligible: false,
      category: 'navigation_error',
      reason: 'Failure occurred during navigation/network activity, not element resolution — not a selector issue.',
    };
  }

  // Default-deny: anything unrecognized goes to a human.
  return {
    eligible: false,
    category: 'unknown',
    reason: 'Error message did not match any known selector-failure signature; defaulting to human review.',
  };
}

const LOCATOR_CALL_START =
  /(?:page|frame)\.(?:locator|getByRole|getByText|getByTestId|getByLabel|getByPlaceholder|getByAltText|getByTitle)\(/;

// The span of one Playwright locator/getBy call on a line, through its balanced closing paren. Scans character by
// character and skips quoted strings, so getByRole('button', { name: 'Submit (confirm)' }) is measured correctly.
export function findLocatorCallSpan(line) {
  const startMatch = LOCATOR_CALL_START.exec(line);
  if (!startMatch) return null;

  const openParenIndex = startMatch.index + startMatch[0].length - 1;
  let depth = 0;
  let quote = null;

  for (let i = openParenIndex; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i++; // skip an escaped character, including an escaped quote
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return { start: startMatch.index, end: i + 1 };
    }
  }
  return null; // unbalanced on this line: a call spanning lines can't be validated
}

/**
 * Gate 2. @param {{oldString: string, newString: string}} edit
 * @returns {{rejected: boolean, reason?: string}}
 */
export function validateDiff(edit) {
  const oldLines = edit.oldString.split('\n');
  const newLines = edit.newString.split('\n');

  // A legitimate locator swap never adds or removes a line; this stops an extra statement being smuggled in.
  if (oldLines.length !== newLines.length) {
    return {
      rejected: true,
      reason: 'Edit changes the number of lines — only a single-line locator value swap is auto-applied.',
    };
  }

  let changed = 0;
  for (let i = 0; i < oldLines.length; i++) {
    const oldLine = oldLines[i];
    const newLine = newLines[i];
    if (oldLine === newLine) continue; // unchanged context line
    changed++;

    if (/\bexpect\(/.test(oldLine) || /\bexpect\(/.test(newLine)) {
      return { rejected: true, reason: `Line ${i + 1} touches an expect(...) assertion — not eligible for auto-fix.` };
    }

    const oldSpan = findLocatorCallSpan(oldLine);
    const newSpan = findLocatorCallSpan(newLine);
    if (!oldSpan || !newSpan) {
      return {
        rejected: true,
        reason: `Line ${i + 1} changed but doesn't contain a recognizable Playwright locator call.`,
      };
    }

    // Only the locator call itself may differ; everything outside its span must be byte-for-byte identical.
    const oldOutside = oldLine.slice(0, oldSpan.start) + oldLine.slice(oldSpan.end);
    const newOutside = newLine.slice(0, newSpan.start) + newLine.slice(newSpan.end);
    if (oldOutside !== newOutside) {
      return { rejected: true, reason: `Line ${i + 1} changes text outside the locator call itself.` };
    }
  }

  if (changed === 0) return { rejected: true, reason: 'oldString and newString are identical — nothing to change.' };
  if (changed > 1) {
    return { rejected: true, reason: `Edit changes ${changed} lines — fix one locator per edit and verify it.` };
  }
  return { rejected: false };
}
