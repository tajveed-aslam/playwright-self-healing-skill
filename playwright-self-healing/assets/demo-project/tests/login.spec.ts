import { test, expect } from '@playwright/test';

// Fictional "Example Shop" sign-in page. The developers renamed the button's id during a redesign,
// so the test's CSS selector below is stale: a selector problem the skill can heal.
const SIGN_IN_PAGE = `<!doctype html>
<html><body>
  <h1>Example Shop</h1>
  <form>
    <label>Email <input type="email" name="email"></label>
    <label>Password <input type="password" name="password"></label>
    <button type="button" id="signin-submit">Sign in</button>
  </form>
  <p id="welcome" hidden>Welcome back!</p>
  <script>
    document.getElementById('signin-submit').addEventListener('click', () => {
      document.getElementById('welcome').hidden = false;
    });
  </script>
</body></html>`;

test('shows the sign-in form', async ({ page }) => {
  await page.setContent(SIGN_IN_PAGE);
  await expect(page.getByRole('heading', { name: 'Example Shop' })).toBeVisible();
});

test('user can sign in', async ({ page }) => {
  await page.setContent(SIGN_IN_PAGE);
  await page.getByLabel('Email').fill('demo.user@example.com');
  await page.getByLabel('Password').fill('not-a-real-password');
  await page.locator('#login-button').click();
  await expect(page.locator('#welcome')).toBeVisible();
});
