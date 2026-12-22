import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import config from './playwright.config';
import { SETUP_PREPARATION_BUDGET_MS } from './tests/e2e/helpers/clerk-session-deadlines';

async function loadConfig(ci: string) {
  vi.stubEnv('CI', ci);
  vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
  vi.resetModules();
  try {
    return (await import('./playwright.config')).default;
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
}

describe('playwright config', () => {
  let localConfig: typeof config;
  let ciConfig: typeof config;

  beforeAll(async () => {
    localConfig = await loadConfig('');
    ciConfig = await loadConfig('true');
  });

  it('runs a cleanup project after every project that depends on global setup', () => {
    const projects = config.projects ?? [];
    const setupProject = projects.find((project) => project.name === 'setup');
    const cleanupProject = projects.find(
      (project) => project.name === 'cleanup',
    );

    expect(setupProject?.teardown).toBe('cleanup');
    expect(cleanupProject?.testMatch).toEqual(/global-teardown\.ts/);
    expect(cleanupProject?.use?.storageState).toBeUndefined();
  });

  // BUG-328: global setup reserves its session deadlines once preparation
  // ends (tests/e2e/helpers/clerk-session-deadlines.test.ts); until then it
  // has the preparation budget.
  it('gives global setup its preparation budget', () => {
    const setup = config.projects?.find((project) => project.name === 'setup');

    expect(setup?.timeout).toBe(SETUP_PREPARATION_BUDGET_MS);
  });

  // BUG-328: Playwright page waits have no timeout by default. Bounded waits
  // make a hung Clerk wait fail with its own error, well inside the deadlines.
  it('bounds page waits in global setup and teardown', () => {
    const testTimeout = config.timeout ?? 30_000;

    for (const name of ['setup', 'cleanup']) {
      const use = config.projects?.find(
        (project) => project.name === name,
      )?.use;

      for (const timeout of [use?.actionTimeout, use?.navigationTimeout]) {
        expect(timeout).toBeGreaterThan(0);
        expect(timeout).toBeLessThanOrEqual(testTimeout / 2);
      }
    }
  });

  it('defers cleanup auth-state loading until global teardown executes', () => {
    const source = readFileSync('playwright.config.ts', 'utf8');

    expect(source).not.toContain('E2E_CLERK_AUTH_STATE_PATH');
    expect(source).not.toContain("from './tests/e2e/helpers/clerk-auth';");
    expect(source).not.toContain(
      "storageState: 'test-results/.auth/e2e-user.json'",
    );
  });

  it('uses production server mode for e2e webServer', () => {
    const webServer = config.webServer;
    if (!Array.isArray(webServer)) {
      throw new Error('Expected a target check followed by the app server.');
    }

    expect(webServer[1]?.reuseExistingServer).toBe(false);
    expect(webServer[1]?.url).toBe(`${config.use?.baseURL}/api/health`);
  });

  // Next also reads .env.production.local, which Playwright does not load.
  it('gives Next the same local fallback address as the suite', () => {
    const { use, webServer } = localConfig;
    if (!Array.isArray(webServer)) throw new Error('Missing app server');
    expect(use?.baseURL).toBe('http://127.0.0.1:3000');
    expect(webServer[1]?.env?.NEXT_PUBLIC_APP_URL).toBe(use?.baseURL);
  });

  // BUG-360: Playwright probes each server before starting its command, and
  // keeps probing while it runs. No probe may race the target check.
  it.each([
    ['', 'pnpm build && pnpm start'],
    ['true', 'pnpm start'],
  ])(
    'waits for a local target before the first app probe or build (CI=%j)',
    (ci, serverCommand) => {
      const { webServer } = ci ? ciConfig : localConfig;

      if (!Array.isArray(webServer)) {
        throw new Error('A check in the app command races the health probe.');
      }
      expect(webServer).toHaveLength(2);
      const [check, app] = webServer;
      expect(check?.url).toBeUndefined();
      expect(check?.port).toBeUndefined();
      expect(check?.command).toBe(
        'pnpm exec tsx scripts/test-lanes/check-local-e2e-target.ts',
      );
      expect(check?.wait).toEqual({ stdout: /^E2E target is local$/m });
      expect(app?.command).toBe(serverCommand);
    },
  );

  it('keeps one local bootstrap retry on setup instead of the global default', () => {
    const setupProject = localConfig.projects?.find(
      (project) => project.name === 'setup',
    );
    expect(setupProject?.retries).toBe(1);
  });
});
