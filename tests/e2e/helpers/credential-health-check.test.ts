import { afterEach, describe, expect, it, vi } from 'vitest';
import { SETUP_PREPARATION_BUDGET_MS } from './clerk-session-deadlines';
import {
  CLERK_PREFLIGHT_DEADLINE_MS,
  type CredentialHealthCheckServices,
  CredentialValidationError,
  fetchWithTimeout,
  runE2ECredentialHealthCheck,
} from './credential-health-check';

type RequiredEnvKey =
  | 'DATABASE_URL'
  | 'CLERK_SECRET_KEY'
  | 'E2E_CLERK_USER_USERNAME'
  | 'E2E_CLERK_USER_PASSWORD'
  | 'STRIPE_SECRET_KEY'
  | 'NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY'
  | 'NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL';

function createEnv(
  overrides: Partial<Record<RequiredEnvKey, string | undefined>> = {},
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    DATABASE_URL:
      'postgresql://postgres:postgres@localhost:5432/addiction_boards_test',
    CLERK_SECRET_KEY: 'sk_test_clerk',
    E2E_CLERK_USER_USERNAME: 'e2e-test@example.com',
    E2E_CLERK_USER_PASSWORD: 'E2eTestPass1',
    STRIPE_SECRET_KEY: 'sk_test_stripe',
    NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY: 'price_monthly',
    NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL: 'price_annual',
    ...overrides,
  } as NodeJS.ProcessEnv;
}

function createServices(
  overrides: Partial<CredentialHealthCheckServices> = {},
): CredentialHealthCheckServices {
  return {
    checkDatabaseConnectivity: vi.fn(async (_sql) => {}),
    verifyMigrationLedger: vi.fn(async (_sql) => {}),
    verifyIdempotencySchema: vi.fn(async (_sql) => {}),
    resolveClerkUserId: vi.fn(async () => 'user_123'),
    verifyClerkPassword: vi.fn(async () => true),
    verifyStripeSecretKey: vi.fn(async (_stripe) => {}),
    verifyStripePriceId: vi.fn(async (_input) => {}),
    ...overrides,
  };
}

describe('fetchWithTimeout', () => {
  it('aborts when the timeout elapses', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error('signal missing'));
            return;
          }

          signal.addEventListener(
            'abort',
            () => {
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              );
            },
            { once: true },
          );
        }),
    );

    vi.useFakeTimers();

    try {
      const promise = fetchWithTimeout(
        'https://example.com/slow',
        {
          method: 'GET',
        },
        5_000,
      );
      const rejection = expect(promise).rejects.toMatchObject({
        name: 'AbortError',
      });

      await vi.advanceTimersByTimeAsync(5_000);

      await rejection;
    } finally {
      vi.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('aborts when the caller signal aborts before timeout', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error('signal missing'));
            return;
          }

          signal.addEventListener(
            'abort',
            () => {
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              );
            },
            { once: true },
          );
        }),
    );

    const callerController = new AbortController();

    try {
      const promise = fetchWithTimeout(
        'https://example.com/slow',
        {
          method: 'GET',
          signal: callerController.signal,
        },
        30_000,
      );

      callerController.abort();

      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
      const forwardedSignal = fetchSpy.mock.calls[0]?.[1]?.signal;
      expect(forwardedSignal).toBeDefined();
      expect(forwardedSignal).not.toBe(callerController.signal);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('forwards caller abort reason to the internal signal', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error('signal missing'));
            return;
          }

          signal.addEventListener(
            'abort',
            () => {
              reject(signal.reason);
            },
            { once: true },
          );
        }),
    );

    const callerController = new AbortController();
    const abortReason = new Error('caller-cancelled');

    try {
      const promise = fetchWithTimeout(
        'https://example.com/slow',
        {
          method: 'GET',
          signal: callerController.signal,
        },
        30_000,
      );

      callerController.abort(abortReason);

      await expect(promise).rejects.toBe(abortReason);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('runE2ECredentialHealthCheck', () => {
  // DEBT-508: preflight already finds the Clerk user to verify its password,
  // so it hands that ID to the seed and the run spends one lookup, not three.
  it('runs all validators when credentials are valid and returns the Clerk user it verified', async () => {
    const services = createServices();
    const env = createEnv();

    await expect(
      runE2ECredentialHealthCheck({
        env,
        services,
      }),
    ).resolves.toEqual({ clerkUserId: 'user_123' });

    const databaseCallArg = vi.mocked(services.checkDatabaseConnectivity).mock
      .calls[0]?.[0];
    const schemaCallArg = vi.mocked(services.verifyIdempotencySchema).mock
      .calls[0]?.[0];
    const migrationCallArg = vi.mocked(services.verifyMigrationLedger).mock
      .calls[0]?.[0];
    expect(databaseCallArg).toBeDefined();
    expect(migrationCallArg).toBeDefined();
    expect(schemaCallArg).toBeDefined();
    expect(migrationCallArg).toBe(databaseCallArg);
    expect(schemaCallArg).toBe(databaseCallArg);
    expect(
      vi.mocked(services.checkDatabaseConnectivity).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(services.verifyMigrationLedger).mock.invocationCallOrder[0] ??
        0,
    );
    expect(
      vi.mocked(services.verifyMigrationLedger).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(services.verifyIdempotencySchema).mock.invocationCallOrder[0] ??
        0,
    );
    expect(services.resolveClerkUserId).toHaveBeenCalledWith({
      email: env.E2E_CLERK_USER_USERNAME,
      clerkSecretKey: env.CLERK_SECRET_KEY,
      deadlineAt: expect.any(Number),
    });
    expect(services.verifyClerkPassword).toHaveBeenCalledWith({
      userId: 'user_123',
      password: env.E2E_CLERK_USER_PASSWORD,
      clerkSecretKey: env.CLERK_SECRET_KEY,
      deadlineAt: expect.any(Number),
    });
    // BUG-330: both calls share one deadline.
    expect(
      vi.mocked(services.verifyClerkPassword).mock.calls[0]?.[0].deadlineAt,
    ).toBe(
      vi.mocked(services.resolveClerkUserId).mock.calls[0]?.[0].deadlineAt,
    );
    const stripeSecretCallArg = vi.mocked(services.verifyStripeSecretKey).mock
      .calls[0]?.[0];
    const stripePriceCallArgs = vi
      .mocked(services.verifyStripePriceId)
      .mock.calls.map(([input]) => input);
    expect(stripeSecretCallArg).toBeDefined();
    expect(stripePriceCallArgs).toHaveLength(2);
    expect(
      stripePriceCallArgs.map(({ priceId, plan }) => ({ plan, priceId })),
    ).toEqual([
      {
        plan: 'monthly',
        priceId: env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY,
      },
      {
        plan: 'annual',
        priceId: env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL,
      },
    ]);
    expect(
      stripePriceCallArgs.every(({ stripe }) => stripe === stripeSecretCallArg),
    ).toBe(true);
  });

  it('fails with actionable missing env errors and skips external calls', async () => {
    const services = createServices();
    const env = createEnv({
      DATABASE_URL: undefined,
      CLERK_SECRET_KEY: undefined,
      E2E_CLERK_USER_USERNAME: undefined,
      E2E_CLERK_USER_PASSWORD: undefined,
      STRIPE_SECRET_KEY: undefined,
      NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY: undefined,
      NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL: undefined,
    });

    let caughtError: Error | null = null;
    try {
      await runE2ECredentialHealthCheck({
        env,
        services,
      });
    } catch (error) {
      caughtError = error as Error;
    }

    expect(caughtError).toBeInstanceOf(Error);
    const message = caughtError?.message ?? '';
    expect(message).toContain(
      '[E2E_PREFLIGHT] Credential validation failed (7):',
    );
    expect(message).toContain('[E2E_PREFLIGHT:DATABASE_URL_MISSING]');
    expect(message).toContain('[E2E_PREFLIGHT:CLERK_SECRET_KEY_MISSING]');
    expect(message).toContain(
      '[E2E_PREFLIGHT:E2E_CLERK_USER_USERNAME_MISSING]',
    );
    expect(message).toContain(
      '[E2E_PREFLIGHT:E2E_CLERK_USER_PASSWORD_MISSING]',
    );
    expect(message).toContain('[E2E_PREFLIGHT:STRIPE_SECRET_KEY_MISSING]');
    expect(message).toContain(
      '[E2E_PREFLIGHT:STRIPE_MONTHLY_PRICE_ID_MISSING]',
    );
    expect(message).toContain('[E2E_PREFLIGHT:STRIPE_ANNUAL_PRICE_ID_MISSING]');

    expect(services.checkDatabaseConnectivity).not.toHaveBeenCalled();
    expect(services.verifyMigrationLedger).not.toHaveBeenCalled();
    expect(services.verifyIdempotencySchema).not.toHaveBeenCalled();
    expect(services.resolveClerkUserId).not.toHaveBeenCalled();
    expect(services.verifyClerkPassword).not.toHaveBeenCalled();
    expect(services.verifyStripeSecretKey).not.toHaveBeenCalled();
    expect(services.verifyStripePriceId).not.toHaveBeenCalled();
  });

  it('rejects a live-mode Stripe key before any Stripe call, without printing it', async () => {
    const services = createServices();
    const env = createEnv({
      STRIPE_SECRET_KEY: 'sk_live_51ForbiddenLiveKey',
    });

    let caughtError: Error | null = null;
    try {
      await runE2ECredentialHealthCheck({
        env,
        services,
      });
    } catch (error) {
      caughtError = error as Error;
    }

    const message = caughtError?.message ?? '';
    expect(message).toContain(
      '[E2E_PREFLIGHT:STRIPE_SECRET_KEY_NOT_TEST_MODE]',
    );
    expect(message).not.toContain('sk_live_51ForbiddenLiveKey');
    expect(services.verifyStripeSecretKey).not.toHaveBeenCalled();
    expect(services.verifyStripePriceId).not.toHaveBeenCalled();
  });

  // BUG-360: Playwright can start without pnpm test:e2e's host check, and
  // setup writes to the shared test user's rows.
  it('rejects a remote database before any database call, without printing its credentials', async () => {
    const services = createServices();
    const env = createEnv({
      DATABASE_URL: 'postgresql://app:hunter2@ep-example.neon.tech/app',
    });

    const message = await runE2ECredentialHealthCheck({ env, services }).then(
      () => '',
      (error: Error) => error.message,
    );

    expect(message).toContain('[E2E_PREFLIGHT:DATABASE_URL_NOT_LOCAL]');
    expect(message).not.toContain('hunter2');
    expect(services.checkDatabaseConnectivity).not.toHaveBeenCalled();
  });

  it('rejects a remote database even with the retired opt-in set (BUG-360)', async () => {
    const services = createServices();
    const env = {
      ...createEnv({
        DATABASE_URL: 'postgresql://app:hunter2@ep-example.neon.tech/app',
      }),
      ALLOW_NON_LOCAL_DATABASE_URL: 'true',
    };

    await expect(
      runE2ECredentialHealthCheck({ env, services }),
    ).rejects.toThrow('[E2E_PREFLIGHT:DATABASE_URL_NOT_LOCAL]');
    expect(services.checkDatabaseConnectivity).not.toHaveBeenCalled();
  });

  it('aggregates multiple validation failures into one setup error', async () => {
    const env = createEnv();
    const services = createServices({
      checkDatabaseConnectivity: vi.fn(async () => {
        throw new CredentialValidationError(
          'E2E_PREFLIGHT:DATABASE_CONNECT_FAILED',
          'Cannot connect to Postgres with DATABASE_URL.',
          'Verify Neon/Postgres URL, credentials, and network reachability.',
        );
      }),
      verifyStripeSecretKey: vi.fn(async () => {
        throw new CredentialValidationError(
          'E2E_PREFLIGHT:STRIPE_SECRET_KEY_INVALID',
          'Stripe rejected STRIPE_SECRET_KEY.',
          'Use a valid Stripe test secret key (sk_test_...).',
        );
      }),
    });

    const promise = runE2ECredentialHealthCheck({
      env,
      services,
    });

    await expect(promise).rejects.toThrow(
      '[E2E_PREFLIGHT] Credential validation failed (2):',
    );
    await expect(promise).rejects.toThrow(
      '[E2E_PREFLIGHT:DATABASE_CONNECT_FAILED]',
    );
    await expect(promise).rejects.toThrow(
      '[E2E_PREFLIGHT:STRIPE_SECRET_KEY_INVALID]',
    );
  });

  it('exposes all aggregated failures in top-level error cause', async () => {
    const env = createEnv();
    const services = createServices({
      checkDatabaseConnectivity: vi.fn(async () => {
        throw new CredentialValidationError(
          'E2E_PREFLIGHT:DATABASE_CONNECT_FAILED',
          'Cannot connect to Postgres with DATABASE_URL.',
          'Verify Neon/Postgres URL, credentials, and network reachability.',
        );
      }),
      verifyStripeSecretKey: vi.fn(async () => {
        throw new CredentialValidationError(
          'E2E_PREFLIGHT:STRIPE_SECRET_KEY_INVALID',
          'Stripe rejected STRIPE_SECRET_KEY.',
          'Use a valid Stripe test secret key (sk_test_...).',
        );
      }),
    });

    try {
      await runE2ECredentialHealthCheck({
        env,
        services,
      });
      throw new Error('Expected credential health check to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      const topLevelError = error as Error;
      expect(Array.isArray(topLevelError.cause)).toBe(true);
      const causes = topLevelError.cause as CredentialValidationError[];
      expect(causes).toHaveLength(2);
      expect(causes[0]?.code).toBe('E2E_PREFLIGHT:DATABASE_CONNECT_FAILED');
      expect(causes[1]?.code).toBe('E2E_PREFLIGHT:STRIPE_SECRET_KEY_INVALID');
    }
  });

  it('accepts Clerk paginated user-list response shape in the default resolver', async () => {
    const env = createEnv();
    const verifyClerkPassword = vi.fn(async () => true);
    const services: Partial<CredentialHealthCheckServices> = {
      checkDatabaseConnectivity: vi.fn(async (_sql) => {}),
      verifyMigrationLedger: vi.fn(async (_sql) => {}),
      verifyIdempotencySchema: vi.fn(async (_sql) => {}),
      verifyClerkPassword,
      verifyStripeSecretKey: vi.fn(async (_stripe) => {}),
      verifyStripePriceId: vi.fn(async (_input) => {}),
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 'user_123' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    try {
      await expect(
        runE2ECredentialHealthCheck({
          env,
          services,
        }),
      ).resolves.toEqual({ clerkUserId: 'user_123' });

      expect(verifyClerkPassword).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user_123' }),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('sends JSON when verifying Clerk password in the default verifier', async () => {
    const env = createEnv();
    const services: Partial<CredentialHealthCheckServices> = {
      checkDatabaseConnectivity: vi.fn(async (_sql) => {}),
      verifyMigrationLedger: vi.fn(async (_sql) => {}),
      verifyIdempotencySchema: vi.fn(async (_sql) => {}),
      verifyStripeSecretKey: vi.fn(async (_stripe) => {}),
      verifyStripePriceId: vi.fn(async (_input) => {}),
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: 'user_123' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ verified: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    try {
      await expect(
        runE2ECredentialHealthCheck({
          env,
          services,
        }),
      ).resolves.toEqual({ clerkUserId: 'user_123' });

      const verifyPasswordCall = fetchSpy.mock.calls[1];
      const verifyPasswordInit = verifyPasswordCall?.[1];

      expect(verifyPasswordCall?.[0]).toContain('/verify_password');
      expect(verifyPasswordInit?.method).toBe('POST');
      expect(verifyPasswordInit?.headers).toMatchObject({
        'Content-Type': 'application/json',
      });
      expect(verifyPasswordInit?.body).toBe(
        JSON.stringify({ password: env.E2E_CLERK_USER_PASSWORD }),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('fails with schema drift code when idempotency column check fails', async () => {
    const env = createEnv();
    const services = createServices({
      verifyIdempotencySchema: vi.fn(async () => {
        throw new CredentialValidationError(
          'E2E_PREFLIGHT:SCHEMA_DRIFT_IDEMPOTENCY_KEYS',
          'Database schema drift detected: idempotency_keys.completed_at column is missing.',
          'Run migrations against this database (pnpm db:migrate).',
        );
      }),
    });

    await expect(
      runE2ECredentialHealthCheck({
        env,
        services,
      }),
    ).rejects.toThrow('[E2E_PREFLIGHT:SCHEMA_DRIFT_IDEMPOTENCY_KEYS]');
  });

  it('wraps unexpected validator errors with a deterministic error code', async () => {
    const env = createEnv();
    const rootCause = new Error('timeout');
    const services = createServices({
      resolveClerkUserId: vi.fn(async () => {
        throw rootCause;
      }),
    });

    try {
      await runE2ECredentialHealthCheck({
        env,
        services,
      });
      throw new Error('Expected credential health check to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      const topLevelError = error as Error;
      expect(topLevelError.message).toContain('[E2E_PREFLIGHT:UNEXPECTED]');
      expect(Array.isArray(topLevelError.cause)).toBe(true);
      const topLevelCauses = topLevelError.cause as CredentialValidationError[];
      expect(topLevelCauses).toHaveLength(1);
      const wrappedError = topLevelCauses[0];
      if (wrappedError === undefined) {
        throw new Error('Expected wrapped credential validation error');
      }
      expect(wrappedError.code).toBe('E2E_PREFLIGHT:UNEXPECTED');
      expect(wrappedError.cause).toBe(rootCause);
    }
  });

  it('preserves cause on CredentialValidationError', () => {
    const rootCause = new Error('root');
    const error = new CredentialValidationError(
      'E2E_PREFLIGHT:TEST',
      'test message',
      'test fix',
      { cause: rootCause },
    );

    expect(error.cause).toBe(rootCause);
  });
});

// BUG-330: preflight's Clerk calls share one deadline inside setup's budget.
// Each answer below comes after 14 seconds and asks for a 7-second wait, so
// the user lookup alone held preflight 52 seconds before the deadline.
describe('runE2ECredentialHealthCheck against a slow, rate-limited Clerk API', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fails with the Clerk credential error within the preflight deadline', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          const answer = setTimeout(
            () =>
              resolve(
                new Response('slow down', {
                  status: 429,
                  headers: { 'retry-after': '7' },
                }),
              ),
            14_000,
          );
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(answer);
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const { resolveClerkUserId, verifyClerkPassword, ...notClerk } =
      createServices();
    const startedAt = Date.now();

    const outcome = runE2ECredentialHealthCheck({
      env: createEnv(),
      services: notClerk,
    }).catch((error: unknown) => ({ message: String(error), at: Date.now() }));
    await vi.advanceTimersByTimeAsync(SETUP_PREPARATION_BUDGET_MS);
    const settled = await outcome;

    expect(settled).toMatchObject({
      message: expect.stringContaining('E2E_PREFLIGHT:CLERK_API_UNAVAILABLE'),
    });
    expect((settled as { at: number }).at - startedAt).toBeLessThanOrEqual(
      CLERK_PREFLIGHT_DEADLINE_MS,
    );
    expect(CLERK_PREFLIGHT_DEADLINE_MS).toBeLessThan(
      SETUP_PREPARATION_BUDGET_MS,
    );
    expect(resolveClerkUserId).not.toHaveBeenCalled();
    expect(verifyClerkPassword).not.toHaveBeenCalled();
  });
});
