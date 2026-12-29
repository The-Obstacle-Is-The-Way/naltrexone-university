import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import type { CheckoutSessionCreateParams } from '@/src/adapters/shared/stripe-types';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import {
  createTestCheckoutRenewalMetadata,
  createTestRenewalTerms,
} from '@/src/application/test-helpers/renewal-terms';
import { quoteTrialEnd } from '@/src/domain/services';
import {
  createStripeCheckoutSession,
  getBlockingSubscriptionStatus,
  SUBSCRIPTION_LIST_LIMIT,
} from './stripe-checkout-sessions';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const sha256Hasher = new NobleSha256Hasher();

const DAY_MS = 24 * 60 * 60 * 1000;
const fixedNowMs = 1_700_000_000_000;
const TRIAL_ENDS_AT = quoteTrialEnd(new Date(fixedNowMs));
const TRIAL_END_SECONDS = TRIAL_ENDS_AT.getTime() / 1_000;

function sessionUrl(id: string): string {
  return `https://checkout.stripe.test/${id}`;
}

function expireCall(sessionId: string) {
  return { sessionId };
}

describe('getBlockingSubscriptionStatus', () => {
  it('has no blocking status for an absent entry or absent status', () => {
    expect(getBlockingSubscriptionStatus(undefined)).toBeNull();
    expect(getBlockingSubscriptionStatus({ id: 'sub_no_status' })).toBeNull();
  });
});

describe('createStripeCheckoutSession', () => {
  const appUserId = crypto.randomUUID();
  const input = {
    userId: appUserId,
    externalCustomerId: 'cus_123',
    ...createTestRenewalTerms('monthly'),
    successUrl: 'https://app/success',
    cancelUrl: 'https://app/cancel',
  };
  const priceIds = { monthly: 'price_m', annual: 'price_a' } as const;
  const nowMs = () => fixedNowMs;
  let logger: FakeLogger;
  // The fake reads this clock when it creates a Session (`created` second
  // and 24h `expires_at`); cases move it only while seeding.
  let fakeNowMs = fixedNowMs;

  beforeEach(() => {
    logger = new FakeLogger();
    fakeNowMs = fixedNowMs;
  });

  function createFake(): FakeStripeCheckoutClient {
    const stripe = new FakeStripeCheckoutClient(() => fakeNowMs);
    stripe.seedCustomer({}, { id: 'cus_123' });
    return stripe;
  }

  function createCheckout(
    stripe: FakeStripeCheckoutClient,
    checkoutInput: typeof input & { trialEndsAt?: Date } = input,
  ): Promise<{ url: string }> {
    return createStripeCheckoutSession({
      stripe,
      input: checkoutInput,
      priceIds,
      logger,
      operationalAlerts: new FakeOperationalAlerts(),
      nowMs,
    });
  }

  // Seeds an open Session for the customer through the fake's own `create`
  // under the requested clock, so `expires_at` lands where the case needs it.
  async function seedOpenSession(
    stripe: FakeStripeCheckoutClient,
    session: {
      priceId?: string;
      metadata?: Record<string, string>;
      clockMs?: number;
    } = {},
  ): Promise<string> {
    const { priceId = 'price_m', metadata, clockMs = fixedNowMs } = session;
    const params: CheckoutSessionCreateParams = {
      mode: 'subscription',
      customer: 'cus_123',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: 'https://app/success',
      cancel_url: 'https://app/cancel',
      ...(metadata ? { metadata } : {}),
    };
    const before = fakeNowMs;
    fakeNowMs = clockMs;
    const created = await stripe.checkout.sessions.create(params, {
      idempotencyKey: `seed_existing:${randomUUID()}`,
    });
    fakeNowMs = before;
    return created.id;
  }

  function failFirstInspection(
    stripe: FakeStripeCheckoutClient,
    sessionId: string,
  ): void {
    let failed = false;
    stripe.setRetrieveOverride((session) => {
      if (session.id === sessionId && !failed) {
        failed = true;
        throw new Error('retrieve failed');
      }
      return session;
    });
  }

  // BUG-385 overturns BUG-310's choice to keep paid Checkout on dynamic
  // methods: no test exercises another method's renewals, refunds or
  // disputes, so paid and trial Checkout offer only cards, card wallets
  // included, as the add-card Session does.
  it.each([
    ['paid', input],
    ['trial-start', { ...input, trialEndsAt: TRIAL_ENDS_AT }],
  ] as const)(
    'offers only cards on the %s Checkout',
    {
      meta: {
        ruleProof: {
          file: 'src/adapters/gateways/stripe/stripe-checkout-sessions.test.ts',
          title: 'offers only cards on the %s Checkout',
        },
      },
    },
    async (_label, checkoutInput) => {
      const stripe = createFake();

      await createCheckout(stripe, checkoutInput);

      const params = stripe.createCalls[0]?.params;
      expect(params).toHaveProperty('allowed_payment_method_types', ['card']);
      expect(params).not.toHaveProperty('payment_method_types');
    },
  );

  // A Session opened before that change can stay open for up to 24 hours
  // and offer more than cards. It is replaced, not handed back.
  it('expires a same-price open session that offers more than cards and creates a card-only one', async () => {
    const stripe = createFake();
    stripe.setAccountPaymentMethodTypes(['card', 'cashapp', 'klarna']);
    const existingId = await seedOpenSession(stripe, {
      metadata: createTestCheckoutRenewalMetadata({
        userId: appUserId,
        hashDisclosure: (text) => sha256Hasher.hash(text),
      }),
      clockMs: fixedNowMs - DAY_MS + 1_000,
    });
    const seededCreates = stripe.createCalls.length;

    const result = await createCheckout(stripe);

    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(result).not.toEqual({ url: sessionUrl(existingId) });
    const created = stripe.createCalls.slice(seededCreates);
    expect(created).toHaveLength(1);
    expect(created[0]?.params).toHaveProperty('allowed_payment_method_types', [
      'card',
    ]);
    expect(logger.warnCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Expiring existing checkout session to enforce requested checkout terms',
          context: expect.objectContaining({ offersOnlyCards: false }),
        }),
      ]),
    );
  });

  // If Stripe ever offered more than cards on a Session created with the
  // card-only allow-list, creating another would not help. The checkout
  // refuses at once, and says why, instead of walking the recovery chain.
  it('refuses at once when Stripe offers more than cards on a Session it just created with the allow-list', async () => {
    const stripe = createFake();
    stripe.setRetrieveOverride((session) => ({
      ...session,
      payment_method_types: ['card', 'link'],
    }));

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
    });

    expect(stripe.createCalls).toHaveLength(1);
    expect(logger.errorCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Stripe offered more than cards on a Checkout Session created with a card-only allow-list',
        }),
      ]),
    );
  });

  // The deploy transition: the earlier code opened a Session under the same
  // key without the allow-list. Stripe refuses that key with other
  // parameters, so the create falls back to the request-fingerprint key.
  it('replaces a Session opened under the same key without the allow-list, through the request-fingerprint key', async () => {
    const probe = createFake();
    await createCheckout(probe);
    const firstCall = probe.createCalls[0];
    const primaryKey = firstCall?.options?.idempotencyKey;
    if (!firstCall || !primaryKey) throw new Error('Expected the first create');
    const earlierParams = structuredClone(firstCall.params);
    delete earlierParams.allowed_payment_method_types;
    const stripe = createFake();
    stripe.setAccountPaymentMethodTypes(['card', 'cashapp']);
    const earlier = await stripe.checkout.sessions.create(earlierParams, {
      idempotencyKey: primaryKey,
    });
    const seededCreates = stripe.createCalls.length;

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.expireCalls).toEqual([expireCall(earlier.id)]);
    expect(
      stripe.createCalls
        .slice(seededCreates)
        .map((call) => call.options?.idempotencyKey),
    ).toEqual([
      primaryKey,
      expect.stringMatching(
        new RegExp(
          `^checkout_session_recovery:${appUserId}:monthly:request:[0-9a-f]{16}$`,
        ),
      ),
    ]);
    await expect(
      stripe.checkout.sessions.retrieve('cs_fake_2'),
    ).resolves.toEqual(
      expect.objectContaining({ payment_method_types: ['card'] }),
    );
  });

  // DEBT-414 F15: a consent text can exceed Stripe's 500-character metadata
  // values, so a Session carries its SHA-256 and the webhook verifies it
  // against the disclosure registry.
  it('carries the consent text as its SHA-256, keeping every metadata value within Stripe limits', async () => {
    const stripe = createFake();
    const disclosureSnapshot = `Long consent text. ${'x'.repeat(630)}`;

    await createCheckout(stripe, { ...input, disclosureSnapshot });

    const metadata = stripe.createCalls[0]?.params.metadata ?? {};
    expect(metadata).toMatchObject({
      renewal_disclosure_hash: sha256Hasher.hash(disclosureSnapshot),
      renewal_disclosure_version: input.disclosureVersion,
    });
    expect(metadata).not.toHaveProperty('renewal_disclosure_snapshot');
    for (const value of Object.values(metadata)) {
      expect(String(value).length).toBeLessThanOrEqual(500);
    }
  });

  it('uses a deterministic fallback idempotency key when caller key is missing', async () => {
    const stripe = createFake();

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_1'),
    });

    expect(stripe.createCalls).toEqual([
      {
        params: expect.objectContaining({
          consent_collection: { terms_of_service: 'required' },
        }),
        options: { idempotencyKey: `checkout_session:${appUserId}:monthly` },
      },
    ]);
  });

  it('creates a fresh session when deterministic fallback key replays a session expiring at the injected nowMs boundary', async () => {
    // The first Session the fake creates expires exactly at the frozen now
    // (its clock sits a day back for that create only); the recovery create
    // happens at the frozen now.
    let stripe: FakeStripeCheckoutClient;
    stripe = new FakeStripeCheckoutClient(() =>
      stripe.createCalls.length <= 1 ? fixedNowMs - DAY_MS : fixedNowMs,
    );

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.createCalls.map(({ options }) => options)).toEqual([
      { idempotencyKey: `checkout_session:${appUserId}:monthly` },
      {
        idempotencyKey: `checkout_session_recovery:${appUserId}:monthly:cs_fake_1`,
      },
    ]);
  });

  it('throws STRIPE_ERROR when recovered session is missing URL', async () => {
    let stripe: FakeStripeCheckoutClient;
    stripe = new FakeStripeCheckoutClient(() =>
      stripe.createCalls.length <= 1 ? fixedNowMs - DAY_MS : fixedNowMs,
    );
    const withoutUrl = (session: { id: string; url: string | null }) =>
      session.id === 'cs_fake_2' ? { ...session, url: null } : session;
    stripe.setCreateResponseOverride(withoutUrl);
    stripe.setRetrieveOverride(withoutUrl);

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe Checkout Session URL is missing',
    });

    expect(stripe.createCalls).toHaveLength(2);
  });

  it('preserves this-binding when calling subscriptions.list', async () => {
    const stripe = createFake();
    // The fake's `list` reads `this`, as the SDK method does; without the
    // adapter's `.bind` the call would throw instead of listing.
    stripe.seedSubscription({
      id: 'sub_active',
      customer: 'cus_123',
      status: 'active',
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    expect(stripe.subscriptions.listCalls).toEqual([
      { customer: 'cus_123', status: 'all', limit: SUBSCRIPTION_LIST_LIMIT },
    ]);
  });

  it.each(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'])(
    'rejects checkout with ALREADY_SUBSCRIBED while the customer has a %s Subscription',
    async (status) => {
      const stripe = createFake();
      stripe.seedSubscription({
        id: 'sub_blocking',
        customer: 'cus_123',
        status,
      });

      await expect(createCheckout(stripe)).rejects.toMatchObject({
        code: 'ALREADY_SUBSCRIBED',
      });

      expect(stripe.listCalls).toEqual([]);
      expect(stripe.createCalls).toEqual([]);
    },
  );

  it('creates a checkout session when every Subscription is canceled or incomplete_expired', async () => {
    const stripe = createFake();
    stripe.seedSubscription({
      id: 'sub_canceled',
      customer: 'cus_123',
      status: 'canceled',
    });
    stripe.seedSubscription({
      id: 'sub_incomplete_expired',
      customer: 'cus_123',
      status: 'incomplete_expired',
    });

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_1'),
    });

    // BUG-343: the same listing runs again once the Session is settled.
    expect(stripe.subscriptions.listCalls).toEqual([
      { customer: 'cus_123', status: 'all', limit: SUBSCRIPTION_LIST_LIMIT },
      { customer: 'cus_123', status: 'all', limit: SUBSCRIPTION_LIST_LIMIT },
    ]);
    expect(stripe.createCalls).toHaveLength(1);
  });

  it('fails closed when Stripe returns an unrecognized subscription status', async () => {
    const stripe = createFake();
    stripe.seedSubscription({
      id: 'sub_future_status',
      customer: 'cus_123',
      status: 'future_status',
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe subscription status is invalid',
    });

    expect(stripe.listCalls).toEqual([]);
    expect(stripe.createCalls).toEqual([]);
  });

  it('reuses an existing open checkout session when plan price matches and expires after the injected nowMs boundary', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe, {
      metadata: createTestCheckoutRenewalMetadata({
        userId: appUserId,
        hashDisclosure: (text) => sha256Hasher.hash(text),
      }),
      clockMs: fixedNowMs - DAY_MS + 1_000,
    });
    const seededCreates = stripe.createCalls.length;

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl(existingId),
    });

    expect(stripe.retrieveRequests).toEqual([
      { sessionId: existingId, params: { expand: ['line_items'] } },
    ]);
    expect(stripe.createCalls.slice(seededCreates)).toEqual([]);
  });

  it('expires an existing same-price checkout session when trial terms are requested', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe, {
      clockMs: fixedNowMs - DAY_MS + 1_000,
    });
    const seededCreates = stripe.createCalls.length;

    await expect(
      createCheckout(stripe, { ...input, trialEndsAt: TRIAL_ENDS_AT }),
    ).resolves.toEqual({ url: sessionUrl('cs_fake_2') });

    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(stripe.createCalls.slice(seededCreates)).toEqual([
      {
        params: expect.objectContaining({
          payment_method_collection: 'if_required',
          subscription_data: expect.objectContaining({
            trial_end: TRIAL_END_SECONDS,
          }),
        }),
        options: {
          idempotencyKey: `checkout_session_recovery:${appUserId}:monthly:${existingId}:trial:${TRIAL_END_SECONDS}`,
        },
      },
    ]);
    expect(logger.warnCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Expiring existing checkout session to enforce requested checkout terms',
        }),
      ]),
    );
  });

  it('does not return stale URL when same-price session is already inactive', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe);
    const seededCreates = stripe.createCalls.length;
    stripe.setRetrieveOverride((session) =>
      session.id === existingId ? { ...session, status: 'complete' } : session,
    );

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(stripe.expireCalls).toEqual([]);
  });

  it('does not return stale URL when same-price session expires at the injected nowMs boundary', async () => {
    const stripe = createFake();
    await seedOpenSession(stripe, { clockMs: fixedNowMs - DAY_MS });
    const seededCreates = stripe.createCalls.length;

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(stripe.expireCalls).toEqual([]);
  });

  it('expires mismatched open checkout session and creates a new session', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe, { priceId: 'price_a' });
    const seededCreates = stripe.createCalls.length;

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(
      stripe.createCalls.slice(seededCreates).map(({ options }) => options),
    ).toEqual([{ idempotencyKey: `checkout_session:${appUserId}:monthly` }]);
  });

  it('throws STRIPE_ERROR when expiring mismatched session fails', async () => {
    const stripe = createFake();
    await seedOpenSession(stripe, { priceId: 'price_a' });
    stripe.setExpireFault(() => {
      throw new Error('expire failed');
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Failed to expire existing checkout session',
    });
  });

  it('creates a new session when Stripe no longer holds the session it expires', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe, { priceId: 'price_a' });
    const seededCreates = stripe.createCalls.length;
    // Stripe's 404 for a Session it does not hold (the contract's twelfth
    // scenario); the fault leaves the Session expired so it is not reused.
    stripe.setExpireFault((sessionId) => {
      stripe.markExpired(sessionId);
      throw Object.assign(
        new Error(`No such checkout session: '${sessionId}'`),
        {
          type: 'StripeInvalidRequestError',
          rawType: 'invalid_request_error',
          code: 'resource_missing',
          statusCode: 404,
          param: 'session',
        },
      );
    });

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });
    await expect(
      stripe.checkout.sessions.retrieve(existingId),
    ).resolves.toEqual(expect.objectContaining({ status: 'expired' }));

    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(logger.infoCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          context: { sessionId: existingId, status: 'missing' },
          msg: 'Checkout session had already ended when it was expired',
        }),
      ]),
    );
    expect(logger.warnCalls).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Failed to expire existing checkout session after failed inspection; continuing with checkout creation',
        }),
      ]),
    );
  });

  it('creates a new session when the session it expires has already expired', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe, { priceId: 'price_a' });
    const seededCreates = stripe.createCalls.length;
    // The Session expires just before the adapter expires it, so the fake
    // refuses with Stripe's 400, which has no code (BUG-343); the adapter
    // reads the Session's status instead of the message.
    stripe.setExpireFault((sessionId) => {
      stripe.markExpired(sessionId);
    });

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(logger.infoCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          context: { sessionId: existingId, status: 'expired' },
          msg: 'Checkout session had already ended when it was expired',
        }),
      ]),
    );
  });

  it('throws STRIPE_ERROR when an expire fails and the session is still open, whatever the message says', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe, { priceId: 'price_a' });
    const seededCreates = stripe.createCalls.length;
    stripe.setExpireFault(() => {
      throw Object.assign(
        new Error('This checkout session has already expired'),
        { rawType: 'api_error' },
      );
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Failed to expire existing checkout session',
    });

    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(stripe.createCalls.slice(seededCreates)).toEqual([]);
    expect(logger.infoCalls).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Checkout session had already ended when it was expired',
        }),
      ]),
    );
  });

  it('creates a new checkout session when existing session inspection fails', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe);
    const seededCreates = stripe.createCalls.length;
    const seededRetrieves = stripe.retrieveCalls.length;
    failFirstInspection(stripe, existingId);

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.retrieveCalls.slice(seededRetrieves)).toEqual([
      existingId,
      'cs_fake_2',
    ]);
    expect(stripe.expireCalls).toEqual([expireCall(existingId)]);
    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(logger.warnCalls).toContainEqual({
      context: expect.objectContaining({
        sessionId: existingId,
        error: { name: 'Error' },
      }),
      msg: 'Failed to inspect existing checkout session',
    });
  });

  it('retries a failed pre-create expire during post-create reconciliation', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe);
    const seededCreates = stripe.createCalls.length;
    const seededRetrieves = stripe.retrieveCalls.length;
    failFirstInspection(stripe, existingId);
    let expireFailures = 0;
    stripe.setExpireFault(() => {
      if (expireFailures === 0) {
        expireFailures += 1;
        throw new Error('pre-create expire failed');
      }
    });

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    // The refused pre-create expire is settled by reading the Session, which
    // is still open, so the failure stands (BUG-343).
    expect(stripe.retrieveCalls.slice(seededRetrieves)).toEqual([
      existingId,
      existingId,
      'cs_fake_2',
    ]);
    expect(stripe.expireCalls).toEqual([
      expireCall(existingId),
      expireCall(existingId),
    ]);
    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(logger.warnCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Failed to expire existing checkout session after failed inspection; continuing with checkout creation',
        }),
      ]),
    );
  });

  it('throws when inspection and both expire attempts fail', async () => {
    const stripe = createFake();
    const existingId = await seedOpenSession(stripe);
    failFirstInspection(stripe, existingId);
    stripe.setExpireFault(() => {
      throw new Error('expire failed');
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Failed to reconcile open checkout sessions',
    });

    expect(stripe.expireCalls).toEqual([
      expireCall(existingId),
      expireCall(existingId),
    ]);
  });

  it('throws STRIPE_ERROR when created session is missing URL', async () => {
    const stripe = createFake();
    const withoutUrl = (session: { id: string; url: string | null }) => ({
      ...session,
      url: null,
    });
    stripe.setCreateResponseOverride(withoutUrl);
    stripe.setRetrieveOverride(withoutUrl);

    await expect(createCheckout(stripe)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe Checkout Session URL is missing',
    });
  });
});
