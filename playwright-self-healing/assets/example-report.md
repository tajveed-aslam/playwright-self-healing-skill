# Self-healing report

_Generated 2026-12-14T15:07:01.272Z_

1 healed · 1 need a human · 0 gave up

| Test | Outcome | Failure type | Attempts |
|---|---|---|---|
| tests/cart.spec.ts > cart total adds up the items | 🧑 Needs a human | `assertion_mismatch` | — |
| tests/login.spec.ts > user can sign in | ✅ Healed | `locator_timeout` | 1/3 |

## 🧑 Needs a human: tests/cart.spec.ts > cart total adds up the items

**Failure type:** `assertion_mismatch`. The locator resolved and returned a real value that differs from expected — likely a product change, not a selector problem.

Error:

```
Error: expect(locator).toHaveText(expected) failed

Locator:  getByTestId('cart-total')
Expected: "Total: $20.00"
Received: "Total: $18.00"
Timeout:  2000ms

Call log:
  - Expect "toHaveText" getByTestId('cart-total') with timeout 2000ms
  - waiting for getByTestId('cart-total')
```

## ✅ Healed: tests/login.spec.ts > user can sign in

**Failure type:** `locator_timeout`.

**Fix** in `tests/login.spec.ts:30`, verified by a passing re-run (attempt 1 of 3):

```diff
- await page.locator('#login-button').click();
+ await page.getByRole('button', { name: 'Sign in' }).click();
```
