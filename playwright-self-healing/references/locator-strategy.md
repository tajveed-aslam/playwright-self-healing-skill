# Choosing the replacement locator

Read this before proposing your first fix. The goal is a locator that finds the element the test **meant**,
and keeps finding it after the next redesign.

## 1. Work out what the test meant

- Read the lines around the failure: what does the test do with the element (click "submit", fill "email",
  check a banner)? The variable name, the old selector (`#login-button`) and the test title are strong hints.
- If the locator lives in a page object or helper, fix it there (and set `"file"` in the edit accordingly).

## 2. Find it in the page snapshot

`run` shows Playwright's accessibility snapshot from the moment of failure, for example:

```yaml
- heading "Example Shop" [level=1]
- textbox "Email"
- button "Sign in" [ref=e8]
```

Each line is `role "accessible name"`. Ignore the `[ref=…]` markers: they are snapshot-internal and are not
selectors. The snapshot shows roles, names and values, not ids, classes or `data-testid` attributes; if you
need those, read the app's source.

If no element in the snapshot plausibly matches what the test meant, **stop**. A missing element is a product
change, not a stale selector.

## 3. Prefer, in this order

| Prefer | Example | Why |
|---|---|---|
| Role + name | `page.getByRole('button', { name: 'Sign in' })` | What users see; survives markup changes |
| Label | `page.getByLabel('Email')` | Stable for form fields |
| Test id (if the app has them) | `page.getByTestId('checkout-submit')` | Explicit contract with developers |
| Text | `page.getByText('Welcome back')` | Fine for unique static text |
| CSS | `page.locator('[data-qa="total"]')` | Only when nothing above works |

Avoid: invented ids, `nth-child`/positional chains, long CSS paths, XPath, and `.first()` to silence a
strict-mode violation unless the test really means "the first one".

## Strict-mode violations

The locator matched several elements. Narrow it to the one the test meant: add the accessible name
(`getByRole('button', { name: 'Save' })`), or scope it (`page.getByRole('dialog').getByRole('button', ...)`)
only if that stays on one line in one locator call.

## Keep each fix to one locator

Gate 2 accepts a change to one `page.`/`frame.` locator call (`locator`, `getByRole`, `getByText`, `getByTestId`,
`getByLabel`, `getByPlaceholder`, `getByAltText`, `getByTitle`) on one line, with everything else on the line
unchanged. A test with two stale locators needs two edits; apply both, then verify once.
