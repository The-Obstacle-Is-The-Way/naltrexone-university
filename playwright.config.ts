import { defineConfig, devices } from '@playwright/test';
import { config } from 'dotenv';
import { SETUP_PREPARATION_BUDGET_MS } from './tests/e2e/helpers/clerk-session-deadlines';
import { installRunnerStreamRedaction } from './tests/e2e/helpers/e2e-stream-redaction';

// Prefer `.env.local` for developer-specific secrets, with `.env` as a fallback.
// Never override explicitly provided environment variables.
config({ path: '.env.local', override: false, quiet: true });
config({ path: '.env', override: false, quiet: true });

const baseURL = process.env.NEXT_PUBLIC_APP_URL || 'http://127.0.0.1:3000';

// BUG-330: the runner shows the web server's output (`stdout: 'pipe'` below),
// which can carry Clerk's development token and Stripe IDs, and CI logs are
// public, so all it writes passes the E2E log redaction. Vitest imports this
// file to check its policy and keeps its own output.
installRunnerStreamRedaction(process.env, [process.stdout, process.stderr]);

// BUG-328: page waits have no timeout by default. Bounded waits make a hung
// Clerk wait fail with its own error; the session deadlines in
// tests/e2e/helpers/clerk-session-deadlines.ts cover the steps Playwright never
// times out. CI's whole setup takes about 5 seconds.
const SESSION_LIFECYCLE_TIMEOUTS = {
  actionTimeout: 15_000,
  navigationTimeout: 15_000,
};

// Keep this a command. Unit tests import this file with whatever .env.local holds.
const CHECK_LOCAL_TARGET =
  'pnpm exec tsx scripts/test-lanes/check-local-e2e-target.ts';
const START_SERVER = process.env.CI ? 'pnpm start' : 'pnpm build && pnpm start';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // Product and cleanup failures must fail the run on their first attempt.
  retries: 0,
  // All authenticated E2E tests share a single test user, so concurrent workers
  // cause session and bookmark state conflicts. Use 1 worker to run sequentially.
  workers: 1,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL,
    trace: process.env.CI ? 'off' : 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      // Bounded bootstrap recovery only; this retries preflight, seed/reset,
      // and auth together, not just provider-availability failures.
      retries: process.env.CI ? 2 : 1,
      teardown: 'cleanup',
      testMatch: /global\.setup\.ts/,
      timeout: SETUP_PREPARATION_BUDGET_MS,
      use: SESSION_LIFECYCLE_TIMEOUTS,
    },
    {
      name: 'cleanup',
      testMatch: /global-teardown\.ts/,
      use: SESSION_LIFECYCLE_TIMEOUTS,
    },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: /.*\.spec\.ts/,
      testIgnore: [
        /global\.setup\.ts/,
        /stripe-hosted-.*\.spec\.ts/,
        /mobile-layout\.spec\.ts/,
      ],
    },
    {
      // DEBT-468: re-runs the @mobile-smoke journeys, plus the layout probe,
      // at a 375×667 phone viewport. The billing QA procedure checks 390×844
      // by hand (docs/guides/qa/billing-and-entitlement.md).
      name: 'mobile-smoke',
      use: { ...devices['Pixel 5'], viewport: { width: 375, height: 667 } },
      dependencies: ['setup'],
      grep: /@mobile-smoke/,
      testMatch: /.*\.spec\.ts/,
      testIgnore: [/global\.setup\.ts/, /stripe-hosted-.*\.spec\.ts/],
    },
    {
      name: 'stripe-hosted',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: /stripe-hosted-.*\.spec\.ts/,
    },
  ],
  webServer: [
    // BUG-360: Playwright probes a server before its command and while it
    // starts. A second probe can succeed before a failing command exits.
    // Finish the target check in a separate step with no URL to probe.
    {
      command: CHECK_LOCAL_TARGET,
      wait: { stdout: /^E2E target is local$/m },
    },
    {
      command: START_SERVER,
      // Trial add-card signs its Checkout consent state. Production and preview
      // carry their own CONSENT_STATE_SECRET; the isolated E2E server gets a
      // test-only one unless the environment supplies it.
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        ),
        // Next can otherwise read a different app address from .env.production.local.
        NEXT_PUBLIC_APP_URL: baseURL,
        CONSENT_STATE_SECRET:
          process.env.CONSENT_STATE_SECRET ??
          'e2e-only-consent-state-secret-not-for-production',
      },
      // BUG-330: Clerk logs a client it signed out silently only here.
      stdout: 'pipe',
      url: `${baseURL}/api/health`,
      reuseExistingServer: false,
      timeout: 120000,
    },
  ],
});
