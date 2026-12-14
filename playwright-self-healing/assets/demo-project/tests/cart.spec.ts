import { test, expect } from '@playwright/test';

// Fictional "Example Shop" cart. The selector is fine; the TOTAL is wrong (a product bug or a price change).
// Gate 1 must refuse to "heal" this: changing the test would hide a real regression.
const CART_PAGE = `<!doctype html>
<html><body>
  <h1>Your cart</h1>
  <ul>
    <li>Notebook: $12.00</li>
    <li>Pen set: $8.00</li>
  </ul>
  <p data-testid="cart-total">Total: $18.00</p>
</body></html>`;

test('cart total adds up the items', async ({ page }) => {
  await page.setContent(CART_PAGE);
  await expect(page.getByTestId('cart-total')).toHaveText('Total: $20.00', { timeout: 2000 });
});
