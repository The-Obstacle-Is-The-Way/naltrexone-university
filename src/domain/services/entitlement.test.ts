import { describe, expect, it } from 'vitest';
import type { Subscription } from '../entities';
import { createSubscription } from '../test-helpers';
import {
  AllSubscriptionStatuses,
  type SubscriptionStatus,
} from '../value-objects';
import {
  determineNonEntitledReason,
  isEntitled,
  type NonEntitledReason,
} from './entitlement';

describe('isEntitled', () => {
  const now = new Date('2026-01-31T12:00:00Z');

  it('requires now parameter to be explicit', () => {
    // @ts-expect-error isEntitled should require a now parameter for purity.
    const oneArg: (subscription: Subscription | null) => boolean = isEntitled;
    expect(oneArg).toBeTypeOf('function');
  });

  it('returns true for active with future period end', () => {
    const sub = createSubscription({
      status: 'active',
      currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(true);
  });

  it('returns true for inTrial with future period end', () => {
    const sub = createSubscription({
      status: 'inTrial',
      currentPeriodEnd: new Date('2026-02-15T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(true);
  });

  // A scheduled cancellation keeps access until the period ends (DEBT-465
  // Part 3, rule R11).
  it('keeps access until the period ends when cancellation is scheduled', () => {
    const sub = createSubscription({
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(true);
    expect(isEntitled(sub, new Date('2026-03-01T00:00:00Z'))).toBe(false);
  });

  it('returns false for active with expired period', () => {
    const sub = createSubscription({
      status: 'active',
      currentPeriodEnd: new Date('2026-01-15T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(false);
  });

  it('returns false when currentPeriodEnd is exactly now', () => {
    const sub = createSubscription({
      status: 'active',
      currentPeriodEnd: now,
    });
    expect(isEntitled(sub, now)).toBe(false);
  });

  it('returns true for pastDue with future period end', () => {
    const sub = createSubscription({
      status: 'pastDue',
      currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(true);
  });

  it('returns false for pastDue with expired period', () => {
    const sub = createSubscription({
      status: 'pastDue',
      currentPeriodEnd: new Date('2026-01-15T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(false);
  });

  it('returns false for canceled status', () => {
    const sub = createSubscription({
      status: 'canceled',
      currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
    });
    expect(isEntitled(sub, now)).toBe(false);
  });

  it('returns false for null subscription', () => {
    expect(isEntitled(null, now)).toBe(false);
  });
});

describe('determineNonEntitledReason', () => {
  const current = {
    active: 'manage_billing',
    inTrial: 'manage_billing',
    pastDue: 'manage_billing',
    unpaid: 'manage_billing',
    paused: 'manage_billing',
    canceled: 'subscription_canceled',
    paymentProcessing: 'payment_processing',
    paymentFailed: 'subscription_required',
  } satisfies Record<SubscriptionStatus, NonEntitledReason>;

  it.each(AllSubscriptionStatuses)(
    'explains %s during the current period',
    (status) => {
      expect(determineNonEntitledReason(status, true)).toBe(current[status]);
    },
  );

  it.each(AllSubscriptionStatuses)(
    'requires a new subscription after a %s period ends',
    (status) => {
      expect(determineNonEntitledReason(status, false)).toBe(
        'subscription_required',
      );
    },
  );
});
