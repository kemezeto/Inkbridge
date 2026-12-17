import { defineConfig } from '@playwright/test'

// M1 E2E skeleton: tests are added in Inc 2+ (tests/e2e/m1). Keep projects aligned with
// docs/12-m1-acceptance.md (web + electron). No tests exist in Inc 0; run with
// `--pass-with-no-tests` until then.
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  forbidOnly: true,
  retries: 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'web', testMatch: /.*\.web\.spec\.ts/ },
    { name: 'electron', testMatch: /.*\.electron\.spec\.ts/ },
  ],
})
