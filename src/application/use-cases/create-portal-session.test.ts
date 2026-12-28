import { describe, expect, it } from 'vitest';
import { createSubscription } from '@/src/domain/test-helpers';
import type { SubscriptionStatus } from '@/src/domain/value-objects';
import { ApplicationError } from '../errors';
import type { SubscriptionObservation } from '../ports/gateways';
import {
  FakePaymentGateway,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
} from '../test-helpers/fakes';
import { CreatePortalSessionUseCase } from './create-portal-session';

const userId = '11111111-1111-4111-8111-111111111111';

function createPayments() {
  return new FakePaymentGateway({
    externalCustomerId: 'cus_new',
    checkoutUrl: 'https://stripe/checkout',
    portalUrl: 'https://stripe/portal',
    webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
  });
}

async function openPortal(
  status: SubscriptionStatus | null,
  idempotencyKey?: string,
) {
  const payments = createPayments();
  const stripeCustomers = new FakeStripeCustomerRepository();
  await stripeCustomers.insert(userId, 'cus_existing');
  const subscriptions = new FakeSubscriptionRepository(
    status === null ? [] : [createSubscription({ userId, status })],
  );
  const useCase = new CreatePortalSessionUseCase(
    stripeCustomers,
    subscriptions,
    payments,
    () => now,
  );

  const result = await useCase.execute({
    userId,
    returnUrl: 'https://app.example.com/app/billing',
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
  return { payments, result };
}

describe('CreatePortalSessionUseCase', () => {
  it('throws NOT_FOUND when the user has no Stripe customer mapping', async () => {
    const payments = createPayments();

    const useCase = new CreatePortalSessionUseCase(
      new FakeStripeCustomerRepository(),
      new FakeSubscriptionRepository(),
      payments,
      () => now,
    );

    await expect(
      useCase.execute({
        userId,
        returnUrl: 'https://app.example.com/app/billing',
      }),
    ).rejects.toEqual(
      new ApplicationError('NOT_FOUND', 'Stripe customer not found'),
    );
    expect(payments.portalInputs).toEqual([]);
  });

  it('passes a request key to the gateway, and no request options without one', async () => {
    const keyed = await openPortal('active', 'portal-key-1');
    const unkeyed = await openPortal('active');

    expect(keyed.payments.portalOptions).toStrictEqual([
      { idempotencyKey: 'portal-key-1' },
    ]);
    expect(unkeyed.payments.portalOptions).toStrictEqual([undefined]);
  });

  it('creates a paid-profile portal session for a paying subscriber', async () => {
    const { payments, result } = await openPortal('active');

    expect(result).toEqual({ url: 'https://stripe/portal' });
    expect(payments.portalInputs).toEqual([
      {
        externalCustomerId: 'cus_existing',
        returnUrl: 'https://app.example.com/app/billing',
        profile: 'paid',
      },
    ]);
  });

  // DEBT-414 F05: during a trial the only way to add a first card is the
  // add-card flow, which records the learner's consent to be charged.
  it('opens the trial profile, without payment-method changes, during a trial', async () => {
    const { payments } = await openPortal('inTrial');

    expect(payments.portalInputs).toMatchObject([{ profile: 'trial' }]);
  });

  it('fails closed to the trial profile before any subscription is recorded', async () => {
    const { payments } = await openPortal(null);

    expect(payments.portalInputs).toMatchObject([{ profile: 'trial' }]);
  });

  it.each([
    'paymentProcessing',
    'paymentFailed',
    'canceled',
    'unpaid',
    'paused',
    'pastDue',
  ] as const)(
    'opens the paid profile for a %s subscription',
    async (status) => {
      const { payments } = await openPortal(status);

      expect(payments.portalInputs).toMatchObject([{ profile: 'paid' }]);
    },
  );
});

const now = new Date('2026-12-01T00:00:00Z');
const currentPeriodEnd = new Date('2027-01-01T00:00:00Z');
const otherUserId = crypto.randomUUID();
const cancel = {
  userId,
  returnUrl: 'https://app.example.com/app/billing',
  intent: 'cancel',
  idempotencyKey: crypto.randomUUID(),
} as const;

class PortalGateway extends FakePaymentGateway {
  onRead?: () => Promise<void>;
  onCreate?: () => Promise<void>;

  override async readSubscription(input: { externalSubscriptionId: string }) {
    const observation = await super.readSubscription(input);
    await this.onRead?.();
    return observation;
  }

  override async createPortalSession(
    ...args: Parameters<FakePaymentGateway['createPortalSession']>
  ) {
    const session = await super.createPortalSession(...args);
    await this.onCreate?.();
    return session;
  }
}

async function cancellationFixture({
  status = 'active',
  ending = false,
  periodEnd = currentPeriodEnd,
  live = {},
  missingCustomer = false,
}: {
  status?: SubscriptionStatus;
  ending?: boolean;
  periodEnd?: Date;
  live?: Partial<SubscriptionObservation> | null;
  missingCustomer?: boolean;
} = {}) {
  const customers = new FakeStripeCustomerRepository();
  if (!missingCustomer) await customers.insert(userId, 'cus_current');
  const local = createSubscription({
    userId,
    status,
    plan: 'monthly',
    currentPeriodEnd: periodEnd,
    cancelAtPeriodEnd: ending,
  });
  const subscriptions = new FakeSubscriptionRepository([
    { subscription: local, externalSubscriptionId: 'sub_current' },
    {
      subscription: createSubscription({ userId: otherUserId }),
      externalSubscriptionId: 'sub_other',
    },
  ]);
  const observation: SubscriptionObservation = {
    userId,
    externalCustomerId: 'cus_current',
    externalSubscriptionId: 'sub_current',
    status,
    plan: local.plan,
    currentPeriodEnd: new Date(periodEnd),
    cancelAtPeriodEnd: ending,
    startedAt: now,
    billingCycleAnchor: now,
    ...live,
  };
  const payments = new PortalGateway({
    externalCustomerId: 'cus_current',
    checkoutUrl: 'https://stripe/checkout',
    portalUrl: 'https://stripe/portal',
    webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
    ...(live ? { subscription: observation } : {}),
  });
  const useCase = new CreatePortalSessionUseCase(
    customers,
    subscriptions,
    payments,
    () => now,
  );
  return { useCase, payments, subscriptions, customers, observation };
}

describe('Direct cancellation review', () => {
  it.each([
    ['inTrial', 'trial'],
    ['active', 'paid'],
    ['pastDue', 'paid'],
  ] as const)(
    'opens the %s subscriber’s own review with the %s profile',
    async (status, profile) => {
      const { useCase, payments } = await cancellationFixture({ status });
      await expect(useCase.execute(cancel)).resolves.toEqual({
        url: 'https://stripe/portal',
      });
      expect(payments.subscriptionReads).toEqual([
        { externalSubscriptionId: 'sub_current' },
      ]);
      expect(payments.portalInputs).toStrictEqual([
        {
          externalCustomerId: 'cus_current',
          cancelSubscriptionId: 'sub_current',
          returnUrl: cancel.returnUrl,
          profile,
        },
      ]);
      expect(payments.portalOptions).toStrictEqual([undefined]);
    },
  );

  it('refuses a missing local subscription without asking the provider', async () => {
    const { useCase, payments, subscriptions } = await cancellationFixture();
    subscriptions.markUserMissing(userId);
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Subscription not found',
    });
    expect(payments.subscriptionReads).toEqual([]);
    expect(payments.portalInputs).toEqual([]);
  });

  it('propagates a missing provider subscription without opening general management', async () => {
    const { useCase, payments } = await cancellationFixture({ live: null });
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(payments.portalInputs).toEqual([]);
  });

  it.each([
    ['a missing customer', { missingCustomer: true }],
    [
      'a different provider customer',
      { live: { externalCustomerId: 'cus_other' } },
    ],
    [
      'a different provider subscription',
      { live: { externalSubscriptionId: 'sub_other' } },
    ],
    ['a different provider user', { live: { userId: otherUserId } }],
    ['a changed plan', { live: { plan: 'annual' } }],
    [
      'a changed period',
      { live: { currentPeriodEnd: new Date('2027-02-01T00:00:00Z') } },
    ],
    [
      'a trial that converted to paid',
      { status: 'inTrial', live: { status: 'active' } },
    ],
    [
      'a scheduled cancellation in the app',
      { ending: true, live: { cancelAtPeriodEnd: false } },
    ],
    [
      'a scheduled cancellation at the provider',
      { live: { cancelAtPeriodEnd: true } },
    ],
    ['a scheduled cancellation on both sides', { ending: true }],
    ['a canceled subscription', { status: 'canceled' }],
    ['a paused subscription', { status: 'paused' }],
    ['the exact end of the period', { periodEnd: now }],
  ] as const)('refuses %s', async (_, options) => {
    const { useCase, payments } = await cancellationFixture(options);
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(payments.portalInputs).toEqual([]);
  });

  // Make the new observation agree with both repositories. Only the
  // identity that began the request can distinguish it from a valid review.
  it('refuses a replacement subscription even if it became current during the read', async () => {
    const { useCase, payments, subscriptions, observation } =
      await cancellationFixture({
        live: {
          externalSubscriptionId: 'sub_replacement',
          currentPeriodEnd: new Date('2027-02-01T00:00:00Z'),
        },
      });
    payments.onRead = async () => {
      const write = await subscriptions.upsert({
        ...observation,
        expectedVersion: 0,
      });
      expect(write.persisted).toBe(true);
    };
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Subscription is no longer available for cancellation',
    });
    expect(payments.portalInputs).toEqual([]);
  });

  it('refuses a subscription reassigned to a different learner on both sides', async () => {
    const { useCase, payments, subscriptions, customers, observation } =
      await cancellationFixture({
        live: { userId: crypto.randomUUID(), externalCustomerId: 'cus_new' },
      });
    payments.onRead = async () => {
      subscriptions.markUserMissing(userId);
      await customers.insert(
        observation.userId,
        observation.externalCustomerId,
      );
      const write = await subscriptions.upsert({
        ...observation,
        expectedVersion: null,
      });
      expect(write.persisted).toBe(true);
    };
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(payments.portalInputs).toEqual([]);
  });

  it('checks the local owner again after the provider read', async () => {
    const { useCase, payments, subscriptions, observation } =
      await cancellationFixture();
    payments.onRead = async () => {
      subscriptions.markUserMissing(userId);
      const newOwner = crypto.randomUUID();
      await subscriptions.upsert({
        ...observation,
        userId: newOwner,
        expectedVersion: null,
      });
    };
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(payments.portalInputs).toEqual([]);
  });

  it('withholds the URL if the customer changes while opening the session', async () => {
    const { useCase, payments, customers } = await cancellationFixture();
    payments.onCreate = () =>
      customers.insert(userId, 'cus_new', {
        conflictStrategy: 'authoritative',
      });
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Subscription changed. Refresh Billing before trying again.',
    });
    expect(payments.portalInputs).toHaveLength(1);
  });

  it('rechecks on a repeat submission even with the same key', async () => {
    const { useCase, payments, subscriptions } = await cancellationFixture();
    await useCase.execute(cancel);
    subscriptions.markUserMissing(userId);
    await expect(useCase.execute(cancel)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(payments.portalInputs).toHaveLength(1);
  });
});
