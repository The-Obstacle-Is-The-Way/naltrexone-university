import { beforeEach, describe, expect, it } from 'vitest';
import type { StripeCheckoutSession } from '@/src/adapters/shared/stripe-types';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { createTestRenewalTerms } from '@/src/application/test-helpers/renewal-terms';
import {
  DAY_MS,
  latestCheckoutExpiry,
  MS_PER_SECOND,
  quoteTrialEnd,
} from '@/src/domain/services';
import { createStripeCheckoutSession } from './stripe-checkout-sessions';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const MINUTE_MS = 60 * MS_PER_SECOND;

// DEBT-414 F19b: a trial ends at the exact instant the buyer was shown, and
// no page this adapter opens or hands back leaves less than seven full days
// before it.
describe('createStripeCheckoutSession with an exact trial end', () => {
  const customer = 'cus_dated_trial';
  const startMs = Date.UTC(2026, 11, 25, 14, 7, 30);
  const trialEndsAt = quoteTrialEnd(new Date(startMs));
  // The last moment a page that stays open for a day may be created.
  const lastCreateMs = latestCheckoutExpiry(trialEndsAt).getTime() - DAY_MS;
  const input = {
    userId: crypto.randomUUID(),
    externalCustomerId: customer,
    ...createTestRenewalTerms('monthly', true),
    successUrl: 'https://app/success',
    cancelUrl: 'https://app/cancel',
    trialEndsAt,
  };
  const offerChanged = {
    code: 'VALIDATION_ERROR',
    details: { reason: 'subscription_offer_changed' },
  };
  let clockMs: number;
  let logger: FakeLogger;

  beforeEach(() => {
    clockMs = startMs;
    logger = new FakeLogger();
  });

  function createFake(
    options: {
      invoiceDefaultPaymentMethod?: string;
      defaultSource?: string;
    } = {},
  ): FakeStripeCheckoutClient {
    const stripe = new FakeStripeCheckoutClient(() => clockMs);
    stripe.seedCustomer({}, { id: customer, ...options });
    return stripe;
  }

  function createCheckout(
    stripe: FakeStripeCheckoutClient,
    overrides: Partial<typeof input> = {},
  ): Promise<{ url: string }> {
    return createStripeCheckoutSession({
      stripe,
      input: { ...input, ...overrides },
      priceIds: { monthly: 'price_m', annual: 'price_a' },
      logger,
      operationalAlerts: new FakeOperationalAlerts(),
      nowMs: () => clockMs,
    });
  }

  async function openSessionIds(stripe: FakeStripeCheckoutClient) {
    const open = await stripe.checkout.sessions.list({
      customer,
      status: 'open',
      limit: 100,
    });
    return open.data.map(({ id }) => id);
  }

  it('replaces an open page whose trial would end at another time', async () => {
    const stripe = createFake();
    await createCheckout(stripe);
    clockMs += 10 * MINUTE_MS;
    const later = quoteTrialEnd(new Date(clockMs));

    await expect(
      createCheckout(stripe, { trialEndsAt: later }),
    ).resolves.toEqual({ url: 'https://checkout.stripe.test/cs_fake_2' });

    expect(await openSessionIds(stripe)).toEqual(['cs_fake_2']);
  });

  // A buyer opens pricing twice and goes back to the first page. The provider
  // replays that offer's finished page, so an open one must replace it.
  it('opens a live page again for an earlier offer that a later one replaced', async () => {
    const stripe = createFake();
    await createCheckout(stripe);
    clockMs += 5 * MINUTE_MS;
    await createCheckout(stripe, {
      trialEndsAt: quoteTrialEnd(new Date(clockMs)),
    });
    clockMs += MINUTE_MS;

    await expect(createCheckout(stripe)).resolves.toEqual({
      url: 'https://checkout.stripe.test/cs_fake_3',
    });

    expect(await openSessionIds(stripe)).toEqual(['cs_fake_3']);
  });

  it('creates a page at the last moment that leaves seven full days, and none after it', async () => {
    const stripe = createFake();
    clockMs = lastCreateMs;
    await expect(createCheckout(stripe)).resolves.toEqual({
      url: 'https://checkout.stripe.test/cs_fake_1',
    });

    const tooLate = createFake();
    clockMs = lastCreateMs + 1;
    await expect(createCheckout(tooLate)).rejects.toMatchObject(offerChanged);
    expect(tooLate.createCalls).toEqual([]);
  });

  it('checks again before a second create, after Stripe replays a finished page', async () => {
    const stripe = createFake();
    await createCheckout(stripe);
    stripe.markExpired('cs_fake_1');
    const seededCreates = stripe.createCalls.length;
    stripe.setRetrieveOverride((session) => {
      clockMs = lastCreateMs + 1;
      return session;
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject(offerChanged);
    expect(stripe.createCalls.slice(seededCreates)).toHaveLength(1);
    expect(await openSessionIds(stripe)).toEqual([]);
  });

  it.each<[string, Partial<StripeCheckoutSession>]>([
    [
      'stays open past the latest safe start',
      {
        expires_at:
          latestCheckoutExpiry(trialEndsAt).getTime() / MS_PER_SECOND + 1,
      },
    ],
    ['does not say when it expires', { expires_at: undefined }],
  ])('refuses to hand back a page that %s', async (_label, response) => {
    const stripe = createFake();
    const bend = <T extends StripeCheckoutSession>(session: T): T => ({
      ...session,
      ...response,
    });
    stripe.setCreateResponseOverride(bend);
    stripe.setRetrieveOverride(bend);

    await expect(createCheckout(stripe)).rejects.toMatchObject(offerChanged);
  });

  it('refuses a newer page for the same plan whose trial ends at another time, and leaves it open', async () => {
    const stripe = createFake();
    const otherEnd = quoteTrialEnd(new Date(startMs + 10 * MINUTE_MS));
    const probe = createFake();
    await createCheckout(probe, { trialEndsAt: otherEnd });
    const otherParams = probe.createCalls[0]?.params;
    if (!otherParams) throw new Error('Expected the adapter create params');
    await createCheckout(stripe);
    let staged = false;
    stripe.setRetrieveOverride(async (session) => {
      if (staged) return session;
      staged = true;
      clockMs += MS_PER_SECOND;
      await stripe.checkout.sessions.create(otherParams, {
        idempotencyKey: 'concurrent-trial-checkout',
      });
      return session;
    });

    await expect(createCheckout(stripe)).rejects.toMatchObject(offerChanged);
    expect(await openSessionIds(stripe)).toEqual(['cs_fake_2']);
  });

  // The offer says that without a payment method the trial ends with no
  // charge. A method already on file would be charged when it ends.
  it.each([
    ['an invoice default', { invoiceDefaultPaymentMethod: 'pm_on_file' }],
    ['a default source', { defaultSource: 'card_on_file' }],
  ])(
    'refuses a trial for a customer Stripe would already charge through %s',
    async (_label, onFile) => {
      const stripe = createFake(onFile);

      await expect(createCheckout(stripe)).rejects.toMatchObject({
        code: 'STRIPE_ERROR',
      });

      expect(stripe.createCalls).toEqual([]);
      expect(logger.errorCalls).toEqual([
        {
          msg: 'Refused a trial checkout for a customer with a payment method on file',
          context: { userId: input.userId, externalCustomerId: customer },
        },
      ]);
    },
  );
});
