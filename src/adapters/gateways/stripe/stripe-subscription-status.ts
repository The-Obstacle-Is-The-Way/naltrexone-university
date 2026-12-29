import type { StripeSubscriptionStatus } from '@/src/adapters/shared/stripe-types';
import {
  BlockingCheckoutSubscriptionStatuses,
  type SubscriptionStatus,
} from '@/src/domain/value-objects';

const stripeToDomain: Record<StripeSubscriptionStatus, SubscriptionStatus> = {
  incomplete: 'paymentProcessing',
  incomplete_expired: 'paymentFailed',
  trialing: 'inTrial',
  active: 'active',
  past_due: 'pastDue',
  canceled: 'canceled',
  unpaid: 'unpaid',
  paused: 'paused',
};

const domainToStripe: Record<SubscriptionStatus, StripeSubscriptionStatus> = {
  paymentProcessing: 'incomplete',
  paymentFailed: 'incomplete_expired',
  inTrial: 'trialing',
  active: 'active',
  pastDue: 'past_due',
  canceled: 'canceled',
  unpaid: 'unpaid',
  paused: 'paused',
};

export function stripeSubscriptionStatusToSubscriptionStatus(
  status: StripeSubscriptionStatus,
): SubscriptionStatus {
  return stripeToDomain[status];
}

export function subscriptionStatusToStripeSubscriptionStatus(
  status: SubscriptionStatus,
): StripeSubscriptionStatus {
  return domainToStripe[status];
}

const blockingStatuses: ReadonlySet<unknown> = new Set(
  BlockingCheckoutSubscriptionStatuses.map(
    subscriptionStatusToStripeSubscriptionStatus,
  ),
);

// Checkout rejects unknown statuses. Reconciliation skips other listed
// subscriptions it cannot identify as blockers.
export function isBlockingStripeSubscriptionStatus(status: unknown): boolean {
  return blockingStatuses.has(status);
}

// Stripe refuses any update to a Subscription in these statuses.
export const FINAL_STRIPE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'canceled',
  'incomplete_expired',
]);
