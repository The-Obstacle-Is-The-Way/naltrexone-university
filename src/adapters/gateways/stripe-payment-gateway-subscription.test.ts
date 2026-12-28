import { describe, expect, it } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { FakeStripeCheckoutClient } from './stripe/test-helpers/fake-stripe-checkout-client';
import {
  appUserId,
  createGateway,
  liveSubscription,
} from './test-helpers/stripe-payment-gateway-fixtures';

describe('StripePaymentGateway.readSubscription', () => {
  it.each([
    [false, null, false],
    [true, null, true],
    [false, 1_700_000_000, true],
    [false, 1_700_000_001, false],
  ] as const)(
    'retrieves only the requested subscription with flag %s and cancel_at %s',
    async (flag, cancelAt, ending) => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.seedSubscription({ ...liveSubscription(), id: 'sub_other' });
      stripe.seedSubscription({
        ...liveSubscription(),
        cancel_at_period_end: flag,
        cancel_at: cancelAt,
      });

      await expect(
        createGateway(stripe).readSubscription({
          externalSubscriptionId: 'sub_123',
        }),
      ).resolves.toMatchObject({
        externalSubscriptionId: 'sub_123',
        externalCustomerId: 'cus_123',
        userId: appUserId,
        status: 'active',
        plan: 'monthly',
        currentPeriodEnd: new Date(1_700_000_000_000),
        cancelAtPeriodEnd: ending,
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
      expect(stripe.subscriptions.listCalls).toEqual([]);
    },
  );

  it('reports an unreadable portal response as a Stripe read failure', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.seedSubscription(liveSubscription());
    stripe.subscriptions.retrieveOverride = (subscription) => ({
      ...subscription,
      items: { data: [] },
    });

    await expect(
      createGateway(stripe).readSubscription({
        externalSubscriptionId: 'sub_123',
      }),
    ).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe returned an unreadable subscription',
      cause: { code: 'INVALID_WEBHOOK_PAYLOAD' },
    });
  });

  it('refuses missing owner metadata and identifies the portal read in diagnostics', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.seedSubscription(liveSubscription({}));
    const logger = new FakeLogger();

    await expect(
      createGateway(stripe, { logger }).readSubscription({
        externalSubscriptionId: 'sub_123',
      }),
    ).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe subscription metadata.user_id is required',
    });
    expect(logger.errorCalls).toMatchObject([
      {
        context: {
          eventId: 'billing_portal_review',
          type: 'subscriptions.retrieve',
          stripeSubscriptionId: 'sub_123',
        },
      },
    ]);
  });

  it('refuses a subscription from a different test owner', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.seedSubscription(
      liveSubscription({ user_id: appUserId, e2e_owner: 'other' }),
    );
    await expect(
      createGateway(stripe, { webhookE2EOwner: 'ours' }).readSubscription({
        externalSubscriptionId: 'sub_123',
      }),
    ).rejects.toMatchObject({ code: 'STRIPE_ERROR' });
  });
});
