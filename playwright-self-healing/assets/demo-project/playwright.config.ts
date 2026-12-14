import { defineConfig, devices } from '@playwright/test';

// Short timeouts so a stale selector fails in seconds, not the default 30 s.
export default defineConfig({
  testDir: './tests',
  timeout: 15_000,
  use: { actionTimeout: 3_000 },
  reporter: 'list',
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
