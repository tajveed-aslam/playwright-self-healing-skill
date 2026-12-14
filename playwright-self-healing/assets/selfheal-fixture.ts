// OPTIONAL. Only needed on older Playwright versions that don't attach a page snapshot
// ("error-context") to failed tests automatically. Newer versions need nothing.
//
// Usage: copy this file into your tests (e.g. tests/support/selfheal-fixture.ts) and import `test`/`expect`
// from it instead of from '@playwright/test'. On failure it attaches an accessibility snapshot named
// "dom-snapshot", which `selfheal.mjs run` shows to the agent.
import { test as base, expect } from '@playwright/test';

export const test = base;
export { expect };

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return; // passed: nothing to capture
  try {
    const snapshot = await page.locator('body').ariaSnapshot();
    await testInfo.attach('dom-snapshot', { body: snapshot, contentType: 'text/plain' });
  } catch {
    // Best effort: if the page already closed, the skill just reports that no snapshot is available.
  }
});
