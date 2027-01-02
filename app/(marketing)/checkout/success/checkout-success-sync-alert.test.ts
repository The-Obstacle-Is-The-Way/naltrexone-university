import { describe, expect, it } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import type { SubscriptionUpsertResult } from '@/src/application/ports/repositories';
import {
  FakeAuthGateway,
  FakeLogger,
  FakeRateLimiter,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import type { User } from '@/src/domain/entities';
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

class UnwritableSubscriptions extends FakeSubscriptionRepository {
  override async upsert(): Promise<SubscriptionUpsertResult> {
    throw new ApplicationError('INTERNAL_ERROR', 'connection lost');
  }
}

class AlwaysOvertakenSubscriptions extends FakeSubscriptionRepository {
  override async upsert(): Promise<SubscriptionUpsertResult> {
    return { persisted: false, reason: 'version_conflict' };
  }
}

/** Cannot say which of our users this is. */
class FailingAuthGateway extends FakeAuthGateway {
  constructor(private readonly failure: Error) {
    super(buyer);
  }

  override async requireUser(): Promise<User> {
    throw this.failure;
  }
}

/** The alerts after someone returns from Stripe to this session's page. */
async function alertsAfterVisit(
  session: StripeCheckoutSessionLike | Error,
  subscription: StripeSubscriptionLike | Error = subscribed,
  sessionId: string | null = 'cs_test',
  subscriptions = new FakeSubscriptionRepository(),
  authGateway = new FakeAuthGateway(buyer),
) {
  const alerts: string[] = [];
  const stripeCustomers = new FakeStripeCustomerRepository();
  const deps: CheckoutSuccessDeps = {
    authGateway,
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
      checkout: {
        sessions: {
          retrieve: async () => {
            if (session instanceof Error) throw session;
            return session;
          },
        },
      },
      subscriptions: {
        retrieve: async () => {
          if (subscription instanceof Error) throw subscription;
          return subscription;
        },
      },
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

  // The buyer then sees the page's own error, which also leads to Pricing.
  it.each([
    [
      'Stripe does not return the subscription',
      new Error('No such subscription'),
      new FakeSubscriptionRepository(),
      'No such subscription',
    ],
    [
      'the database does not take it',
      subscribed,
      new UnwritableSubscriptions(),
      'connection lost',
    ],
    [
      'something else overtakes every attempt to store it',
      subscribed,
      new AlwaysOvertakenSubscriptions(),
      'Subscription observation version conflicted after 3 attempts',
    ],
  ])(
    'goes out once when %s, and the error stays as it was',
    async (_case, subscription, subscriptions, message) => {
      await expect(
        alertsAfterVisit(purchase, subscription, 'cs_test', subscriptions),
      ).resolves.toEqual({
        alerts: ['completed_checkout_unconfirmed'],
        outcome: expect.stringContaining(message),
      });
    },
  );

  // Nobody knows then whether the visitor paid.
  it('goes out when the database fails before Stripe is asked', async () => {
    const down = new FailingAuthGateway(new Error('connection refused'));

    await expect(
      alertsAfterVisit(purchase, subscribed, 'cs_test', undefined, down),
    ).resolves.toEqual({
      alerts: ['completed_checkout_unconfirmed'],
      outcome: 'connection refused',
    });
  });

  it('goes out when Stripe does not answer', async () => {
    await expect(
      alertsAfterVisit(new Error('Stripe is down')),
    ).resolves.toEqual({
      alerts: ['completed_checkout_unconfirmed'],
      outcome: 'Stripe is down',
    });
  });

  it('does not go out for a learner whom we refuse, whatever address they open', async () => {
    const refused = new FailingAuthGateway(
      new ApplicationError('CONFLICT', 'Email belongs to another account'),
    );

    await expect(
      alertsAfterVisit(purchase, subscribed, 'cs_test', undefined, refused),
    ).resolves.toEqual({
      alerts: [],
      outcome: 'Email belongs to another account',
    });
  });

  it('does not go out for an ID that Stripe does not know', async () => {
    const unknown = Object.assign(new Error('No such checkout.session'), {
      code: 'resource_missing',
    });

    await expect(alertsAfterVisit(unknown)).resolves.toEqual({
      alerts: [],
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
