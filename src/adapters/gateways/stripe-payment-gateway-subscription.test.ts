import { describe, expect, it } from 'vitest';
import { FakeStripeCheckoutClient } from './stripe/test-helpers/fake-stripe-checkout-client';
import {
  createGateway,
  liveSubscription,
} from './test-helpers/stripe-payment-gateway-fixtures';

describe('StripePaymentGateway.readSubscription', () => {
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
});
