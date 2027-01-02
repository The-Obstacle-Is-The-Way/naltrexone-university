import { describe, expect, it } from 'vitest';
import {
  FakeAuthGateway,
  FakeLogger,
  FakeRateLimiter,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import { createUser } from '@/src/domain/test-helpers';
import { syncCheckoutSuccess } from './checkout-success-sync';
import type {
  CheckoutSuccessDeps,
  StripeCheckoutSessionLike,
  StripeSubscriptionLike,
} from './checkout-success-types';

const buyer = createUser();
const purchase: StripeCheckoutSessionLike = {
  mode: 'subscription',
  status: 'complete',
  customer: 'cus_123',
  subscription: 'sub_123',
};
const subscribed: StripeSubscriptionLike = {
  id: 'sub_123',
  customer: 'cus_123',
  status: 'active',
  cancel_at_period_end: false,
  start_date: 1_997_000_000,
  billing_cycle_anchor: 1_997_604_800,
  metadata: { user_id: buyer.id },
  items: {
    data: [
      { current_period_end: 4_000_000_000, price: { id: 'price_monthly' } },
    ],
  },
};
const withUnknownPrice: StripeSubscriptionLike = {
  ...subscribed,
  items: {
    data: [{ current_period_end: 4_000_000_000, price: { id: 'price_old' } }],
  },
};

/** The alerts after someone returns from Stripe to this session's page. */
async function alertsAfterVisit(
  session: StripeCheckoutSessionLike,
  subscription: StripeSubscriptionLike = subscribed,
  sessionId: string | null = 'cs_test',
) {
  const alerts: string[] = [];
  const stripeCustomers = new FakeStripeCustomerRepository();
  const subscriptions = new FakeSubscriptionRepository();
  const deps: CheckoutSuccessDeps = {
    authGateway: new FakeAuthGateway(buyer),
    subscriptionVersions: subscriptions,
    getClerkAuth: async () => ({
      userId: 'clerk_user_1',
      redirectToSignIn: () => {
        throw new Error('should not redirect to sign-in');
      },
    }),
    logger: new FakeLogger(),
    rateLimiter: new FakeRateLimiter(),
    stripe: {
      checkout: { sessions: { retrieve: async () => session } },
      subscriptions: { retrieve: async () => subscription },
    },
    priceIds: { monthly: 'price_monthly', annual: 'price_annual' },
    appUrl: 'https://example.com',
    transaction: (fn) => fn({ stripeCustomers, subscriptions }),
    alertAfterReply: (kind) => {
      alerts.push(kind);
    },
  };
  const outcome = await syncCheckoutSuccess({ sessionId }, deps, (url) => {
    throw new Error(url);
  }).catch((redirect: Error) => redirect.message);
  return { alerts, outcome };
}

// DEBT-559: a buyer whose purchase went through reads "Checkout failed", and
// could buy again.
describe('the alert about a completed checkout that the page cannot confirm', () => {
  it.each([
    ['without a subscription', { ...purchase, subscription: null }, undefined],
    ['for a price that we do not know', purchase, withUnknownPrice],
  ])('goes out for a purchase %s', async (_case, session, subscription) => {
    await expect(alertsAfterVisit(session, subscription)).resolves.toEqual({
      alerts: ['completed_checkout_unconfirmed'],
      outcome: '/pricing?checkout=error',
    });
  });

  it.each([
    ['that is unfinished', { ...purchase, status: 'open', subscription: null }],
    [
      'that only added a card',
      { ...purchase, mode: 'setup', subscription: null },
    ],
  ])('does not go out for a checkout %s', async (_case, session) => {
    await expect(alertsAfterVisit(session)).resolves.toEqual({
      alerts: [],
      outcome: '/pricing?checkout=error',
    });
  });

  it('does not go out for a visit without a checkout', async () => {
    await expect(alertsAfterVisit(purchase, subscribed, null)).resolves.toEqual(
      { alerts: [], outcome: '/pricing?checkout=error' },
    );
  });

  it("does not go out for another account's purchase", async () => {
    const others = {
      ...withUnknownPrice,
      metadata: { user_id: crypto.randomUUID() },
    };

    await expect(alertsAfterVisit(purchase, others)).resolves.toEqual({
      alerts: [],
      outcome: { purchaseOnAnotherAccount: true },
    });
  });

  it('does not go out for a purchase that the page confirms', async () => {
    await expect(alertsAfterVisit(purchase)).resolves.toEqual({
      alerts: [],
      outcome: { status: 'active' },
    });
  });
});
