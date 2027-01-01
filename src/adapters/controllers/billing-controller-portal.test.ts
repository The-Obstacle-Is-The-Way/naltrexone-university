// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import { FakeRateLimiter } from '@/src/application/test-helpers/fakes';
import { createPortalSession } from './billing-controller';
import { createBillingControllerDeps } from './test-helpers/billing-controller-deps';

describe('billing-controller createPortalSession', () => {
  it('returns VALIDATION_ERROR when input is invalid', async () => {
    const deps = createBillingControllerDeps();

    // @ts-expect-error A request without an object.
    const result = await createPortalSession(undefined, deps);

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([]);
  });

  it('returns UNAUTHENTICATED when unauthenticated', async () => {
    const deps = createBillingControllerDeps({ user: null });

    const result = await createPortalSession({}, deps);

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([]);
  });

  it('returns RATE_LIMITED when portal session creation is rate limited', async () => {
    const deps = createBillingControllerDeps({
      rateLimiter: new FakeRateLimiter({
        success: false,
        limit: 20,
        remaining: 0,
        retryAfterSeconds: 60,
      }),
    });

    const result = await createPortalSession({}, deps);

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([]);
  });

  it('rechecks cancellation on each visit without reading or replacing a keyed management result', async () => {
    const rateLimiter = new FakeRateLimiter();
    const deps = createBillingControllerDeps({ rateLimiter });
    const management = { idempotencyKey: crypto.randomUUID() };
    const cancel = { ...management, intent: 'cancel' };
    for (const input of [management, cancel, cancel, management]) {
      await expect(createPortalSession(input, deps)).resolves.toEqual({
        ok: true,
        data: { url: 'https://stripe/portal' },
      });
    }
    const target = {
      userId: deps._fixtures.userId,
      returnUrl: 'https://app.example.com/app/billing',
    };
    expect(deps.createPortalSessionUseCase.inputs).toStrictEqual([
      { ...target, ...management },
      { ...target, intent: 'cancel' },
      { ...target, intent: 'cancel' },
    ]);
    const limit = {
      key: `billing:createPortalSession:${target.userId}`,
      limit: 20,
      windowMs: 60_000,
    };
    expect(rateLimiter.inputs).toEqual([limit, limit, limit]);
  });

  it('checks authentication for direct cancellation', async () => {
    const deps = createBillingControllerDeps({ user: null });
    await expect(
      createPortalSession({ intent: 'cancel' }, deps),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([]);
  });

  it('rate limits a direct review before looking up its target', async () => {
    const deps = createBillingControllerDeps({
      rateLimiter: new FakeRateLimiter({
        success: false,
        limit: 20,
        remaining: 0,
        retryAfterSeconds: 60,
      }),
    });
    await expect(
      createPortalSession({ intent: 'cancel' }, deps),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([]);
  });

  it.each([
    { intent: 'cancel', cancelSubscriptionId: 'sub_other' },
    { intent: 'cancel', userId: crypto.randomUUID() },
    { intent: 'cancel', externalCustomerId: 'cus_other' },
    { intent: 'cancel', returnUrl: 'https://elsewhere.example.com' },
    { intent: 'delete' },
  ])(
    'rejects a caller-selected portal target or unknown intent %#',
    async (input) => {
      const deps = createBillingControllerDeps();
      await expect(
        // @ts-expect-error A browser can still send each of these.
        createPortalSession(input, deps),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
      expect(deps.createPortalSessionUseCase.inputs).toEqual([]);
    },
  );

  it('returns portal URL when inputs are valid', async () => {
    const deps = createBillingControllerDeps({
      appUrl: 'https://app.example.com',
    });

    const result = await createPortalSession({}, deps);

    expect(result).toEqual({
      ok: true,
      data: { url: 'https://stripe/portal' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([
      {
        userId: deps._fixtures.userId,
        returnUrl: 'https://app.example.com/app/billing',
      },
    ]);
  });

  it('returns VALIDATION_ERROR when fresh portal session output is invalid', async () => {
    const deps = createBillingControllerDeps({
      portalOutput: { url: '' },
    });

    const result = await createPortalSession({}, deps);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        fieldErrors: { url: expect.any(Array) },
      },
    });
    expect(deps.createPortalSessionUseCase.inputs).toEqual([
      {
        userId: deps._fixtures.userId,
        returnUrl: 'https://app.example.com/app/billing',
      },
    ]);
  });

  it('replays identical field errors when keyed portal output is invalid', async () => {
    const rateLimiter = new FakeRateLimiter();
    const deps = createBillingControllerDeps({
      portalOutput: { url: '' },
      rateLimiter,
    });
    const input = {
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    const first = await createPortalSession(input, deps);
    const second = await createPortalSession(input, deps);

    expect(first).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid input',
        fieldErrors: {
          url: ['Too small: expected string to have >=1 characters'],
        },
      },
    });
    expect(second).toEqual(first);
    expect(deps.createPortalSessionUseCase.inputs).toHaveLength(1);
    expect(rateLimiter.inputs).toHaveLength(1);
  });

  it('returns the cached portal session when idempotencyKey is reused', async () => {
    const deps = createBillingControllerDeps();

    const input = {
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    const first = await createPortalSession(input, deps);
    const second = await createPortalSession(input, deps);

    expect(first).toEqual({
      ok: true,
      data: { url: 'https://stripe/portal' },
    });
    expect(second).toEqual(first);
    expect(deps.createPortalSessionUseCase.inputs).toHaveLength(1);
    expect(deps.createPortalSessionUseCase.inputs).toEqual([
      {
        userId: deps._fixtures.userId,
        returnUrl: 'https://app.example.com/app/billing',
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      },
    ]);
  });

  it('replays a cached portal session while the reused key is rate limited', async () => {
    const deps = createBillingControllerDeps({
      rateLimiter: new FakeRateLimiter([
        {
          success: true,
          limit: 20,
          remaining: 19,
          retryAfterSeconds: 0,
        },
        {
          success: false,
          limit: 20,
          remaining: 0,
          retryAfterSeconds: 60,
        },
      ]),
    });
    const input = {
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    const first = await createPortalSession(input, deps);
    const second = await createPortalSession(input, deps);

    expect(first).toEqual({
      ok: true,
      data: { url: 'https://stripe/portal' },
    });
    expect(second).toEqual(first);
    expect(deps.createPortalSessionUseCase.inputs).toHaveLength(1);
    expect((deps.rateLimiter as FakeRateLimiter).inputs).toHaveLength(1);
  });

  it('does not cache RATE_LIMITED under the idempotency key', async () => {
    const rateLimiter = new FakeRateLimiter([
      {
        success: false,
        limit: 20,
        remaining: 0,
        retryAfterSeconds: 60,
      },
      {
        success: true,
        limit: 20,
        remaining: 19,
        retryAfterSeconds: 0,
      },
    ]);
    const deps = createBillingControllerDeps({ rateLimiter });

    const input = {
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    const first = await createPortalSession(input, deps);
    expect(first).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });

    const second = await createPortalSession(input, deps);
    expect(second).toEqual({
      ok: true,
      data: { url: 'https://stripe/portal' },
    });
    expect(deps.createPortalSessionUseCase.inputs).toHaveLength(1);
  });

  it('returns NOT_FOUND when use case throws ApplicationError', async () => {
    const deps = createBillingControllerDeps({
      portalThrows: new ApplicationError(
        'NOT_FOUND',
        'Stripe customer not found',
      ),
    });

    const result = await createPortalSession({}, deps);

    expect(result).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Stripe customer not found' },
    });
  });

  it('re-executes a reused key after a missing-customer NOT_FOUND instead of caching it', async () => {
    // A Stripe customer can be created by a later checkout while the
    // billing page's mount-fixed key is still live; the retry must
    // re-evaluate rather than replay a stale not-found for the TTL.
    const deps = createBillingControllerDeps({
      portalThrows: new ApplicationError(
        'NOT_FOUND',
        'Stripe customer not found',
      ),
    });
    const input = {
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    const first = await createPortalSession(input, deps);
    const second = await createPortalSession(input, deps);

    expect(first).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Stripe customer not found' },
    });
    expect(second).toEqual(first);
    expect(deps.createPortalSessionUseCase.inputs).toHaveLength(2);
  });

  it('re-executes portal creation after a transient STRIPE_ERROR under the same key', async () => {
    const deps = createBillingControllerDeps({
      portalThrows: new ApplicationError(
        'STRIPE_ERROR',
        'Stripe temporarily unavailable',
      ),
    });
    const input = {
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    await createPortalSession(input, deps);
    await createPortalSession(input, deps);

    expect(deps.createPortalSessionUseCase.inputs).toHaveLength(2);
    expect((deps.rateLimiter as FakeRateLimiter).inputs).toHaveLength(2);
  });
});
