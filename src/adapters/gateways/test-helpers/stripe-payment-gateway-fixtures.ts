import type { StripePriceIds } from '@/src/adapters/config/stripe-prices';
import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { NobleSha256Hasher } from '../noble-sha256-hasher';
import type { SeededSubscription } from '../stripe/test-helpers/fake-stripe-checkout-client';
import { StripePaymentGateway } from '../stripe-payment-gateway';

export const TEST_WEBHOOK_SECRET = 'whsec_1';
export const TEST_PRICE_IDS = {
  monthly: 'price_m',
  annual: 'price_a',
} as const;
export const appUserId = crypto.randomUUID();

export function createGateway(
  stripe: StripeClient,
  options?: {
    logger?: FakeLogger;
    priceIds?: StripePriceIds;
    consentStateSecret?: string;
    webhookE2EOwner?: string;
    nextWebhookSecret?: string;
  },
) {
  return new StripePaymentGateway({
    stripe,
    webhookSecret: TEST_WEBHOOK_SECRET,
    nextWebhookSecret: options?.nextWebhookSecret,
    consentStateSecret:
      options?.consentStateSecret ?? 'consent-state-secret-at-least-32-bytes',
    priceIds: options?.priceIds ?? TEST_PRICE_IDS,
    logger: options?.logger ?? new FakeLogger(),
    operationalAlerts: new FakeOperationalAlerts(),
    resolveCheckoutDisclosure: () => null,
    sha256Hasher: new NobleSha256Hasher(),
    ...(options?.webhookE2EOwner
      ? { webhookE2EOwner: options.webhookE2EOwner }
      : {}),
  });
}

// The live Subscription the fake serves: the monthly TEST price, owned by the
// test user unless the metadata says otherwise.
export function liveSubscription(
  metadata: Record<string, string> = { user_id: appUserId },
): SeededSubscription {
  return {
    id: 'sub_123',
    customer: 'cus_123',
    status: 'active',
    cancel_at_period_end: false,
    start_date: 1_696_000_000,
    billing_cycle_anchor: 1_696_604_800,
    metadata,
    items: {
      data: [
        {
          current_period_end: 1_700_000_000,
          price: { id: TEST_PRICE_IDS.monthly },
        },
      ],
    },
  };
}
