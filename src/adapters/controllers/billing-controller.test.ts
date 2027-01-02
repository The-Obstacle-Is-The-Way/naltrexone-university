// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import { FakeRateLimiter } from '@/src/application/test-helpers/fakes';
import {
  createCheckoutSession,
  createTrialPaymentMethodSetupSession,
} from './billing-controller';
import { createBillingControllerDeps } from './test-helpers/billing-controller-deps';

describe('billing-controller', () => {
  describe('createTrialPaymentMethodSetupSession', () => {
    const displayedSetupTerms = {
      termsShownTo: crypto.randomUUID(),
      expectedPlan: 'monthly',
      expectedDisclosureVersion: '2026-12-24',
      expectedTrialEndsAt: new Date('2027-01-02T03:04:05.000Z'),
      renewalOptIn: true,
    } as const;

    it('passes only the authenticated user and server-owned return URLs', async () => {
      const deps = createBillingControllerDeps({
        appUrl: 'https://app.example.com',
      });

      const result = await createTrialPaymentMethodSetupSession(
        displayedSetupTerms,
        deps,
      );

      expect(result).toEqual({
        ok: true,
        data: { url: 'https://stripe/setup' },
      });
      expect(deps.createTrialPaymentMethodSetupSessionUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          // BUG-308: prefilled on Stripe's setup page.
          email: 'user@example.com',
          termsShownTo: displayedSetupTerms.termsShownTo,
          expectedPlan: 'monthly',
          expectedDisclosureVersion: '2026-12-24',
          expectedTrialEndsAt: new Date('2027-01-02T03:04:05.000Z'),
          successUrl:
            'https://app.example.com/app/billing?trial_payment_method=success',
          cancelUrl:
            'https://app.example.com/app/billing?trial_payment_method=cancel',
        },
      ]);
    });

    it('returns UNAUTHENTICATED without creating a setup session', async () => {
      const deps = createBillingControllerDeps({ user: null });

      const result = await createTrialPaymentMethodSetupSession(
        displayedSetupTerms,
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
      expect(deps.createTrialPaymentMethodSetupSessionUseCase.inputs).toEqual(
        [],
      );
    });

    it('returns RATE_LIMITED without creating a setup session', async () => {
      const deps = createBillingControllerDeps({
        rateLimiter: new FakeRateLimiter({
          success: false,
          limit: 10,
          remaining: 0,
          retryAfterSeconds: 60,
        }),
      });

      const result = await createTrialPaymentMethodSetupSession(
        displayedSetupTerms,
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'RATE_LIMITED' },
      });
      expect(deps.createTrialPaymentMethodSetupSessionUseCase.inputs).toEqual(
        [],
      );
    });

    it('replays the cached setup URL for a reused idempotency key', async () => {
      const deps = createBillingControllerDeps();
      const input = {
        ...displayedSetupTerms,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      };

      const [first, second] = await Promise.all([
        createTrialPaymentMethodSetupSession(input, deps),
        createTrialPaymentMethodSetupSession(input, deps),
      ]);

      expect(first).toEqual({
        ok: true,
        data: { url: 'https://stripe/setup' },
      });
      expect(second).toEqual(first);
      expect(
        deps.createTrialPaymentMethodSetupSessionUseCase.inputs,
      ).toHaveLength(1);
    });
  });

  describe('createCheckoutSession', () => {
    const expectedOffer = {
      shownTo: crypto.randomUUID(),
      hasTrial: true,
      disclosureVersion: '2026-09-16',
    };

    it('returns VALIDATION_ERROR without creating Checkout when the displayed offer is omitted', async () => {
      const deps = createBillingControllerDeps();

      // @ts-expect-error The offer and the opt-in are missing.
      const result = await createCheckoutSession({ plan: 'monthly' }, deps);

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { expectedOffer: expect.any(Array) },
        },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
      expect(deps._calls.clerkCalls).toEqual([]);
    });

    // DEBT-414 F03: a separate, affirmative renewal opt-in is required.
    it.each([
      ['omitted', {}],
      ['not affirmative', { renewalOptIn: false }],
    ])(
      'returns VALIDATION_ERROR without creating Checkout when the renewal opt-in is %s',
      async (_case, optIn) => {
        const deps = createBillingControllerDeps();

        const result = await createCheckoutSession(
          // @ts-expect-error No case here opts in.
          { plan: 'monthly', expectedOffer, ...optIn },
          deps,
        );

        expect(result).toMatchObject({
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            fieldErrors: { renewalOptIn: expect.any(Array) },
          },
        });
        expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
      },
    );

    it('accepts a same-day revision of a disclosure version', async () => {
      const deps = createBillingControllerDeps();

      const result = await createCheckoutSession(
        {
          plan: 'monthly',
          expectedOffer: {
            ...expectedOffer,
            disclosureVersion: '2026-09-28.2',
          },
          renewalOptIn: true,
        },
        deps,
      );

      expect(result).toMatchObject({ ok: true });
      expect(deps.createCheckoutSessionUseCase.inputs).toMatchObject([
        {
          expectedOffer: { hasTrial: true, disclosureVersion: '2026-09-28.2' },
        },
      ]);
    });

    it('returns VALIDATION_ERROR for a malformed disclosure version', async () => {
      const deps = createBillingControllerDeps();

      const result = await createCheckoutSession(
        {
          plan: 'monthly',
          expectedOffer: {
            ...expectedOffer,
            disclosureVersion: '2026-09-28.x',
          },
          renewalOptIn: true,
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
    });

    // BUG-411: the use case refuses terms that someone else was shown.
    it.each([
      ['missing', undefined],
      ['not a user ID', 'someone'],
    ])(
      'returns VALIDATION_ERROR when whom the offer was shown to is %s',
      async (_case, shownTo) => {
        const deps = createBillingControllerDeps();

        const result = await createCheckoutSession(
          {
            plan: 'monthly',
            // @ts-expect-error A form may name nobody.
            expectedOffer: { ...expectedOffer, shownTo },
            renewalOptIn: true,
          },
          deps,
        );

        expect(result).toMatchObject({
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            fieldErrors: { expectedOffer: expect.any(Array) },
          },
        });
        expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
      },
    );

    // DEBT-414 F19b: a trial offer names the exact end that was displayed.
    const trialOffer = {
      trialEndsAt: new Date('2027-01-02T03:04:05.000Z'),
      signature: 'a'.repeat(64),
    };

    it('passes the displayed trial end and its signature to the use case', async () => {
      const deps = createBillingControllerDeps();

      const result = await createCheckoutSession(
        {
          plan: 'monthly',
          expectedOffer: { ...expectedOffer, trialOffer },
          renewalOptIn: true,
        },
        deps,
      );

      expect(result).toMatchObject({ ok: true });
      expect(deps.createCheckoutSessionUseCase.inputs).toMatchObject([
        { expectedOffer: { ...expectedOffer, trialOffer } },
      ]);
    });

    it.each([
      ['no trial end', { signature: trialOffer.signature }],
      [
        'an invalid trial end',
        { ...trialOffer, trialEndsAt: new Date('tomorrow') },
      ],
      ['a malformed signature', { ...trialOffer, signature: 'forged' }],
    ])(
      'returns VALIDATION_ERROR for a trial offer with %s',
      async (_case, malformed) => {
        const deps = createBillingControllerDeps();

        const result = await createCheckoutSession(
          {
            plan: 'monthly',
            // @ts-expect-error One case leaves out the trial's end.
            expectedOffer: { ...expectedOffer, trialOffer: malformed },
            renewalOptIn: true,
          },
          deps,
        );

        expect(result).toMatchObject({
          ok: false,
          error: { code: 'VALIDATION_ERROR' },
        });
        expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
      },
    );

    it('returns VALIDATION_ERROR when input is invalid', async () => {
      const deps = createBillingControllerDeps();

      const result = await createCheckoutSession(
        // @ts-expect-error There is no weekly plan.
        { plan: 'weekly', expectedOffer, renewalOptIn: true },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { plan: expect.any(Array) },
        },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
    });

    it('returns UNAUTHENTICATED when unauthenticated', async () => {
      const deps = createBillingControllerDeps({ user: null });

      const result = await createCheckoutSession(
        { plan: 'monthly', expectedOffer, renewalOptIn: true },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
    });

    it('returns RATE_LIMITED when checkout is rate limited', async () => {
      const deps = createBillingControllerDeps({
        rateLimiter: new FakeRateLimiter({
          success: false,
          limit: 10,
          remaining: 0,
          retryAfterSeconds: 60,
        }),
      });

      const result = await createCheckoutSession(
        { plan: 'monthly', expectedOffer, renewalOptIn: true },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'RATE_LIMITED' },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
    });

    it('returns checkout URL when inputs are valid', async () => {
      const deps = createBillingControllerDeps({
        appUrl: 'https://app.example.com',
      });

      const result = await createCheckoutSession(
        { plan: 'annual', expectedOffer, renewalOptIn: true },
        deps,
      );

      expect(result).toEqual({
        ok: true,
        data: { url: 'https://stripe/checkout' },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          clerkUserId: 'clerk_1',
          email: 'user@example.com',
          plan: 'annual',
          expectedOffer,
          successUrl:
            'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
          cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        },
      ]);
      expect(deps._calls.clerkCalls).toHaveLength(1);
    });

    it('returns the cached checkout session when idempotencyKey is reused', async () => {
      const deps = createBillingControllerDeps();

      const input = {
        plan: 'monthly',
        expectedOffer,
        renewalOptIn: true,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      } as const;

      const first = await createCheckoutSession(input, deps);
      const second = await createCheckoutSession(input, deps);

      expect(first).toEqual({
        ok: true,
        data: { url: 'https://stripe/checkout' },
      });
      expect(second).toEqual(first);
      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(1);
      expect(deps._calls.clerkCalls).toHaveLength(1);
    });

    it('scopes replay and provider keys to the plan and displayed offer', async () => {
      const deps = createBillingControllerDeps();
      const idempotencyKey = '11111111-1111-1111-1111-111111111111';
      const trial = { ...expectedOffer, trialOffer };
      const paid = { ...expectedOffer, hasTrial: false };
      const first = { plan: 'monthly', expectedOffer: trial } as const;
      const annual = { plan: 'annual' } as const;
      const offers = [
        first,
        { ...annual, expectedOffer: trial },
        {
          ...annual,
          expectedOffer: {
            ...trial,
            trialOffer: {
              ...trialOffer,
              trialEndsAt: new Date('2027-01-02T03:04:06.000Z'),
            },
          },
        },
        { ...annual, expectedOffer: paid },
        {
          ...annual,
          expectedOffer: { ...paid, disclosureVersion: '2026-09-17' },
        },
        {
          ...annual,
          expectedOffer: { ...paid, shownTo: crypto.randomUUID() },
        },
      ];
      for (const offer of [...offers, first]) {
        expect(
          await createCheckoutSession(
            { ...offer, renewalOptIn: true, idempotencyKey },
            deps,
          ),
        ).toMatchObject({ ok: true });
      }
      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(6);
      expect(
        new Set(
          deps.createCheckoutSessionUseCase.inputs.map(
            (input) => input.idempotencyKey,
          ),
        ).size,
      ).toBe(6);
      expect(
        deps.createCheckoutSessionUseCase.inputs[0]?.expectedOffer,
      ).toEqual(first.expectedOffer);
    });

    it('does not cache RATE_LIMITED under the checkout idempotency key', async () => {
      const deps = createBillingControllerDeps({
        rateLimiter: new FakeRateLimiter([
          {
            success: false,
            limit: 10,
            remaining: 0,
            retryAfterSeconds: 60,
          },
          {
            success: true,
            limit: 10,
            remaining: 9,
            retryAfterSeconds: 0,
          },
        ]),
      });
      const input = {
        plan: 'monthly',
        expectedOffer,
        renewalOptIn: true,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      } as const;

      const first = await createCheckoutSession(input, deps);
      expect(first).toMatchObject({
        ok: false,
        error: { code: 'RATE_LIMITED' },
      });

      const second = await createCheckoutSession(input, deps);
      expect(second).toEqual({
        ok: true,
        data: { url: 'https://stripe/checkout' },
      });
      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(1);
    });

    it('replays a cached checkout session while the reused key is rate limited', async () => {
      const deps = createBillingControllerDeps({
        rateLimiter: new FakeRateLimiter([
          {
            success: true,
            limit: 10,
            remaining: 9,
            retryAfterSeconds: 0,
          },
          {
            success: false,
            limit: 10,
            remaining: 0,
            retryAfterSeconds: 60,
          },
        ]),
      });
      const input = {
        plan: 'monthly',
        expectedOffer,
        renewalOptIn: true,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      } as const;

      const first = await createCheckoutSession(input, deps);
      const second = await createCheckoutSession(input, deps);

      expect(first).toEqual({
        ok: true,
        data: { url: 'https://stripe/checkout' },
      });
      expect(second).toEqual(first);
      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(1);
      expect(deps._calls.clerkCalls).toHaveLength(1);
      expect((deps.rateLimiter as FakeRateLimiter).inputs).toHaveLength(1);
    });

    it('returns the cached checkout session when same-form double submit races with the same idempotencyKey', async () => {
      const deps = createBillingControllerDeps();

      const input = {
        plan: 'monthly',
        expectedOffer,
        renewalOptIn: true,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      } as const;

      const [first, second] = await Promise.all([
        createCheckoutSession(input, deps),
        createCheckoutSession(input, deps),
      ]);

      expect(first).toEqual({
        ok: true,
        data: { url: 'https://stripe/checkout' },
      });
      expect(second).toEqual(first);
      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(1);
      expect(deps.createCheckoutSessionUseCase.inputs[0]).toMatchObject({
        idempotencyKey: `11111111-1111-1111-1111-111111111111:monthly:${expectedOffer.shownTo}:trial:2026-09-16`,
      });
    });

    it('returns ALREADY_SUBSCRIBED when use case throws ApplicationError', async () => {
      const deps = createBillingControllerDeps({
        checkoutThrows: new ApplicationError(
          'ALREADY_SUBSCRIBED',
          'Already subscribed',
        ),
      });

      const result = await createCheckoutSession(
        { plan: 'monthly', expectedOffer, renewalOptIn: true },
        deps,
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'ALREADY_SUBSCRIBED', message: 'Already subscribed' },
      });
    });

    it('re-executes a reused key after ALREADY_SUBSCRIBED instead of caching it', async () => {
      // ALREADY_SUBSCRIBED depends on currentPeriodEnd > now, which can lapse
      // within the cache TTL while the billing surface's mount-fixed key
      // never rotates — so the claim aborts and every retry re-evaluates.
      const deps = createBillingControllerDeps({
        checkoutThrows: new ApplicationError(
          'ALREADY_SUBSCRIBED',
          'Already subscribed',
        ),
      });
      const input = {
        plan: 'monthly',
        expectedOffer,
        renewalOptIn: true,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      } as const;

      const first = await createCheckoutSession(input, deps);
      const second = await createCheckoutSession(input, deps);

      expect(first).toEqual({
        ok: false,
        error: { code: 'ALREADY_SUBSCRIBED', message: 'Already subscribed' },
      });
      expect(second).toEqual(first);
      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(2);
    });

    it('re-executes checkout after a transient INTERNAL_ERROR under the same key', async () => {
      const deps = createBillingControllerDeps({
        checkoutThrows: new ApplicationError(
          'INTERNAL_ERROR',
          'Stripe temporarily unavailable',
        ),
      });
      const input = {
        plan: 'monthly',
        expectedOffer,
        renewalOptIn: true,
        idempotencyKey: '11111111-1111-1111-1111-111111111111',
      } as const;

      await createCheckoutSession(input, deps);
      await createCheckoutSession(input, deps);

      expect(deps.createCheckoutSessionUseCase.inputs).toHaveLength(2);
      expect((deps.rateLimiter as FakeRateLimiter).inputs).toHaveLength(2);
    });
  });
});
