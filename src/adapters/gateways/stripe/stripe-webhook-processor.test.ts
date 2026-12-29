import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { resolveCheckoutDisclosure } from '@/lib/checkout-disclosures';
import { STRIPE_API_VERSION } from '@/lib/stripe-api-version';
import type { StripePriceIds } from '@/src/adapters/config/stripe-prices';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { processStripeWebhookEvent } from './stripe-webhook-processor';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const priceIds: StripePriceIds = {
  monthly: 'price_monthly',
  annual: 'price_annual',
};

const appUserId = crypto.randomUUID();

type WebhookEvent = Parameters<FakeStripeCheckoutClient['setWebhookEvent']>[0] &
  object;

function subscriptionFixture(id = 'sub_123') {
  return {
    id,
    customer: 'cus_123',
    status: 'active',
    cancel_at_period_end: false,
    start_date: 1_696_000_000,
    billing_cycle_anchor: 1_696_604_800,
    metadata: { user_id: appUserId },
    items: {
      data: [
        {
          current_period_start: 1_696_000_000,
          current_period_end: 1_800_000_000,
          price: { id: priceIds.monthly },
        },
      ],
    },
  };
}

// The fake hands back the injected event (recording the verification call)
// and serves seeded Subscriptions by id; the event shapes
// stay hand-built test data, as they were.
function createStripe(input: {
  event?: WebhookEvent;
  subscriptionIds?: string[];
}): FakeStripeCheckoutClient {
  const stripe = new FakeStripeCheckoutClient();
  if (input.event) stripe.setWebhookEvent(input.event);
  for (const id of input.subscriptionIds ?? []) {
    stripe.seedSubscription(subscriptionFixture(id));
  }
  return stripe;
}

function processEvent(
  stripe: FakeStripeCheckoutClient,
  overrides: { logger?: FakeLogger; nextWebhookSecret?: string } = {},
) {
  return processStripeWebhookEvent({
    stripe,
    webhookSecret: 'whsec_test',
    nextWebhookSecret: overrides.nextWebhookSecret,
    rawBody: '{}',
    signature: 'sig_test',
    priceIds,
    logger: overrides.logger ?? new FakeLogger(),
    resolveCheckoutDisclosure,
    sha256Hasher: new NobleSha256Hasher(),
  });
}

function consentCheckoutEvent(
  id: string,
  sessionId: string,
  metadata: Record<string, string>,
  customer = 'cus_123',
): WebhookEvent {
  return {
    id,
    type: 'checkout.session.completed',
    created: 1_775_649_600,
    data: {
      object: {
        id: sessionId,
        mode: 'subscription',
        customer,
        client_reference_id: appUserId,
        subscription: 'sub_123',
        consent: { terms_of_service: 'accepted' },
        metadata,
      },
    },
  };
}

function invoiceEvent(
  id: string,
  type: 'invoice.payment_succeeded' | 'invoice.payment_failed',
  references: { root: string | null; nested: string | null },
): WebhookEvent {
  return {
    id,
    type,
    data: {
      object: {
        id: 'in_test_REDACTED',
        object: 'invoice',
        subscription: references.root,
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: references.nested },
        },
      },
    },
  };
}

const missingEvidence = {
  sessionId: null,
  externalCustomerId: null,
  consent: {
    kind: 'unusable',
    datedTrial: false,
    reason: 'consent_marker_missing',
  },
};

const fullRenewalMetadata = {
  checkout_variant: 'standard',
  renewal_user_id: appUserId,
  renewal_plan: 'monthly',
  renewal_amount_cents: '2900',
  renewal_currency: 'usd',
  renewal_frequency: 'month',
  renewal_disclosure_snapshot:
    '$29 is charged when Pro Monthly starts and it renews automatically every month until canceled. Cancel before the next billing date from the Billing page in the app, or contact support@addictionboards.com. By selecting Subscribe Monthly, you authorize recurring monthly charges.',
  renewal_disclosure_version: '2026-08-05',
  renewal_terms_version: '2026-08-05',
  renewal_terms_hash:
    'e6914e723d963b5342dee652c342fb1f748fa5fcfa8067c8d5cf79248c732eb8',
  renewal_cancellation_method:
    'Billing page in the app or support@addictionboards.com',
};

function subscriptionUpdateFor(externalSubscriptionId: string) {
  return {
    userId: appUserId,
    externalCustomerId: 'cus_123',
    externalSubscriptionId,
    plan: 'monthly',
    status: 'active',
    currentPeriodEnd: new Date(1_800_000_000 * 1000),
    cancelAtPeriodEnd: false,
    startedAt: new Date(1_696_000_000 * 1000),
    billingCycleAnchor: new Date(1_696_604_800 * 1000),
  };
}

describe('processStripeWebhookEvent', () => {
  it('maps a constructEvent failure to INVALID_WEBHOOK_SIGNATURE', async () => {
    const logger = new FakeLogger();
    // No event is injected, so the fake's constructEvent throws. This pins the
    // processor's error mapping and argument forwarding only; rejection of a
    // real bad signature is proven with Stripe-generated signatures in
    // tests/integration/webhook-signature-ingress.integration.test.ts.
    const stripe = createStripe({});

    await expect(processEvent(stripe, { logger })).rejects.toMatchObject({
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Invalid webhook signature',
    });

    // BUG-325: anyone can send a bad signature, so it is a warning.
    expect(logger.errorCalls).toEqual([]);
    expect(logger.warnCalls).toHaveLength(1);
    expect(logger.warnCalls[0]).toMatchObject({
      msg: 'Webhook signature verification failed',
      context: { error: { name: 'Error' }, reason: 'other' },
    });
    expect(stripe.webhookCalls).toEqual([
      { rawBody: '{}', signature: 'sig_test', secret: 'whsec_test' },
    ]);
  });

  // A major-release migration overlaps two live endpoints, each signing with
  // its own secret (docs/architecture/integrations/stripe.md). Verification of
  // real signatures by either secret is proven in
  // stripe-webhook-signature.test.ts; this pins what the processor forwards.
  it("tries the next endpoint's secret after the configured one fails", async () => {
    const stripe = createStripe({});

    await expect(
      processEvent(stripe, { nextWebhookSecret: 'whsec_next' }),
    ).rejects.toMatchObject({
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Invalid webhook signature',
    });
    expect(stripe.webhookCalls).toEqual([
      { rawBody: '{}', signature: 'sig_test', secret: 'whsec_test' },
      { rawBody: '{}', signature: 'sig_test', secret: 'whsec_next' },
    ]);
  });

  // Since stripe-node 23.2.0, when a mismatched header's unsigned `secret`
  // entry disagrees with the configured secret, the SDK's text names that
  // secret's length and last four characters. Anyone can send such a header,
  // so none of the SDK's text may ride the error or the log. The real SDK
  // verifies offline.
  it("keeps the SDK's text about the signing secret out of the error and the log", async () => {
    const sdk = new Stripe('sk_test_signature_only', {
      apiVersion: STRIPE_API_VERSION,
    });
    const webhookSecret = 'whsec_configured_secret_wxyz';
    const forged = sdk.webhooks.generateTestHeaderString({
      payload: '{}',
      secret: 'whsec_forged',
    });
    const signature = `${forged},secret=whsec_**rged`;
    const logger = new FakeLogger();
    // The control: on this header, the SDK's own text does name the secret.
    expect(() =>
      sdk.webhooks.constructEvent('{}', signature, webhookSecret),
    ).toThrow(webhookSecret.slice(-4));

    const failure: unknown = await processStripeWebhookEvent({
      stripe: sdk,
      webhookSecret,
      rawBody: '{}',
      signature,
      priceIds,
      logger,
      resolveCheckoutDisclosure: () => null,
      sha256Hasher: new NobleSha256Hasher(),
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Invalid webhook signature',
    });
    expect(logger.warnCalls).toHaveLength(1);
    expect(logger.warnCalls[0]).toMatchObject({
      context: { reason: 'no_matching_signature' },
    });
    expect(JSON.stringify(logger.warnCalls)).not.toContain(
      webhookSecret.slice(-4),
    );
  });

  it('returns base result for unsupported event types', async () => {
    const stripe = createStripe({
      event: {
        id: 'evt_unsupported',
        type: 'charge.refunded',
        data: { object: {} },
      },
    });

    await expect(processEvent(stripe)).resolves.toEqual({
      eventId: 'evt_unsupported',
      type: 'charge.refunded',
    });
    expect(stripe.subscriptions.retrieveCalls).toEqual([]);
  });

  it('refuses a subscription-mode completion with no subscription or evidence marker', async () => {
    const stripe = createStripe({
      event: {
        id: 'evt_missing_subscription',
        type: 'checkout.session.completed',
        data: {
          object: {
            mode: 'subscription',
            id: 'cs_incomplete',
            customer: 'cus_123',
            subscription: null,
          },
        },
      },
    });
    await expect(processEvent(stripe)).rejects.toMatchObject({
      code: 'INVALID_WEBHOOK_PAYLOAD',
      message: 'Stripe consent completion has no subscription',
    });
  });

  it.each([{ subscription: null }, { id: 'cs_test_1' }])(
    'returns the base result for a non-subscription completion with %o',
    async (object) => {
      const stripe = createStripe({
        event: {
          id: 'evt_checkout',
          type: 'checkout.session.completed',
          data: { object },
        },
      });

      await expect(processEvent(stripe)).resolves.toEqual({
        eventId: 'evt_checkout',
        type: 'checkout.session.completed',
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual([]);
    },
  );

  it('retrieves and includes subscriptionUpdate for checkout session events', async () => {
    const logger = new FakeLogger();
    const stripe = createStripe({
      event: {
        id: 'evt_checkout',
        type: 'checkout.session.completed',
        data: { object: { subscription: 'sub_123' } },
      },
      subscriptionIds: ['sub_123'],
    });

    await expect(processEvent(stripe, { logger })).resolves.toEqual({
      eventId: 'evt_checkout',
      type: 'checkout.session.completed',
      subscriptionUpdate: subscriptionUpdateFor('sub_123'),
      completedSubscriptionCheckout: missingEvidence,
    });
    expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
    expect(logger.warnCalls).toEqual([
      {
        context: {
          eventId: 'evt_checkout',
          sessionId: null,
          reason: 'consent_marker_missing',
          type: 'checkout.session.completed',
        },
        msg: 'Stripe subscription Checkout completed without consent evidence',
      },
    ]);
  });

  // BUG-343 option 3: the webhook ends the customer's other open
  // subscription Sessions, so the result names the completed one.
  it('names the completed subscription Checkout and its customer', async () => {
    const stripe = createStripe({
      event: consentCheckoutEvent(
        'evt_checkout_sweep',
        'cs_checkout_123',
        fullRenewalMetadata,
      ),
      subscriptionIds: ['sub_123'],
    });

    const result = await processEvent(stripe);

    expect(result.completedSubscriptionCheckout).toMatchObject({
      sessionId: 'cs_checkout_123',
      externalCustomerId: 'cus_123',
    });
  });

  it('offers no sweep but still reports consent failure without a customer id', async () => {
    const stripe = createStripe({
      event: {
        id: 'evt_checkout_no_customer',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_checkout_123',
            mode: 'subscription',
            customer: null,
            subscription: 'sub_123',
          },
        },
      },
      subscriptionIds: ['sub_123'],
    });

    const result = await processEvent(stripe);

    expect(result.completedSubscriptionCheckout).toMatchObject({
      externalCustomerId: null,
      consent: { kind: 'unusable' },
    });
  });

  it('withholds the sibling sweep for another customer and refuses the evidence', async () => {
    const stripe = createStripe({
      event: consentCheckoutEvent(
        'evt_wrong_customer',
        'cs_wrong_customer',
        fullRenewalMetadata,
        'cus_other',
      ),
      subscriptionIds: ['sub_123'],
    });
    const result = await processEvent(stripe);
    expect(result.completedSubscriptionCheckout).toEqual({
      sessionId: 'cs_wrong_customer',
      externalCustomerId: null,
      consent: {
        kind: 'unusable',
        reason: 'consent_identity_mismatch',
        datedTrial: false,
      },
    });
  });

  it('names no completed subscription Checkout for an expired one', async () => {
    const stripe = createStripe({
      event: {
        ...consentCheckoutEvent(
          'evt_checkout_expired',
          'cs_checkout_123',
          fullRenewalMetadata,
        ),
        type: 'checkout.session.expired',
      },
      subscriptionIds: ['sub_123'],
    });

    const result = await processEvent(stripe);

    expect(result.completedSubscriptionCheckout).toBeUndefined();
  });

  it('returns the exact accepted renewal snapshot for a consent-bearing subscription Checkout completion', async () => {
    const stripe = createStripe({
      event: consentCheckoutEvent(
        'evt_checkout_consent',
        'cs_checkout_123',
        fullRenewalMetadata,
      ),
      subscriptionIds: ['sub_123'],
    });

    await expect(processEvent(stripe)).resolves.toMatchObject({
      completedSubscriptionCheckout: {
        consent: {
          kind: 'verified',
          evidence: {
            checkoutSessionId: 'cs_checkout_123',
            userId: appUserId,
            externalCustomerId: 'cus_123',
            externalSubscriptionId: 'sub_123',
            plan: 'monthly',
            amountCents: 2900,
            currency: 'usd',
            frequency: 'month',
            disclosureSnapshot: fullRenewalMetadata.renewal_disclosure_snapshot,
            disclosureVersion: '2026-08-05',
            termsVersion: '2026-08-05',
            termsHash: fullRenewalMetadata.renewal_terms_hash,
            cancellationMethod:
              'Billing page in the app or support@addictionboards.com',
            acceptedAt: new Date('2026-04-08T12:00:00.000Z'),
            cancellationDeadline: new Date(1_800_000_000 * 1000),
            trialEndsAt: null,
          },
        },
      },
    });
  });

  it.each([
    {
      name: 'accepted consent lacks the complete evidence snapshot',
      eventId: 'evt_checkout_incomplete_consent',
      sessionId: 'cs_checkout_incomplete',
      metadata: { checkout_variant: 'standard', renewal_user_id: appUserId },
      reason: 'consent_evidence_invalid',
    },
    {
      name: 'consent identity differs from the live subscription',
      eventId: 'evt_checkout_mismatched_consent',
      sessionId: 'cs_checkout_mismatched',
      metadata: {
        ...fullRenewalMetadata,
        renewal_user_id: crypto.randomUUID(),
      },
      reason: 'consent_identity_mismatch',
    },
    {
      name: 'a pre-deploy Session carries no consent evidence',
      eventId: 'evt_checkout_legacy_consent',
      sessionId: 'cs_checkout_legacy',
      metadata: { checkout_variant: 'standard' },
      reason: 'consent_evidence_invalid',
    },
  ])(
    'preserves subscription activation and warns when $name',
    async ({ eventId, sessionId, metadata, reason }) => {
      const logger = new FakeLogger();
      const stripe = createStripe({
        event: consentCheckoutEvent(eventId, sessionId, metadata),
        subscriptionIds: ['sub_123'],
      });

      const result = await processEvent(stripe, { logger });

      expect(result).toMatchObject({
        eventId,
        subscriptionUpdate: { externalSubscriptionId: 'sub_123' },
      });
      expect(result.completedSubscriptionCheckout?.consent).toEqual({
        kind: 'unusable',
        reason,
        datedTrial: false,
      });
      expect(logger.warnCalls).toEqual([
        expect.objectContaining({
          context: expect.objectContaining({ eventId, sessionId, reason }),
        }),
      ]);
    },
  );

  it.each([
    {
      type: 'invoice.payment_succeeded' as const,
      eventId: 'evt_invoice_success_nested',
      nested: 'sub_test_REDACTED_nested_success',
    },
    {
      type: 'invoice.payment_failed' as const,
      eventId: 'evt_invoice_failed_nested',
      nested: 'sub_test_REDACTED_nested_failed',
    },
  ])(
    'retrieves and includes subscriptionUpdate for $type events with a nested Clover subscription reference',
    async ({ type, eventId, nested }) => {
      // The Subscription is seeded under the id the invoice references, so
      // the update carries that id back, as a live retrieval would.
      const stripe = createStripe({
        event: invoiceEvent(eventId, type, { root: null, nested }),
        subscriptionIds: [nested],
      });

      await expect(processEvent(stripe)).resolves.toEqual({
        eventId,
        type,
        subscriptionUpdate: subscriptionUpdateFor(nested),
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual([nested]);
    },
  );

  it('prefers nested invoice subscription references over legacy root references when both are present', async () => {
    const stripe = createStripe({
      event: invoiceEvent(
        'evt_invoice_both_refs',
        'invoice.payment_succeeded',
        {
          root: 'sub_test_REDACTED_legacy_root',
          nested: 'sub_test_REDACTED_clover_nested',
        },
      ),
      subscriptionIds: ['sub_test_REDACTED_clover_nested'],
    });

    await processEvent(stripe);

    // Current Clover invoice payloads put the authoritative subscription
    // reference in parent.subscription_details; root is legacy fallback only.
    expect(stripe.subscriptions.retrieveCalls).toEqual([
      'sub_test_REDACTED_clover_nested',
    ]);
  });

  it('returns base result for invoice events when no subscription reference exists', async () => {
    const stripe = createStripe({
      event: invoiceEvent('evt_invoice_no_ref', 'invoice.payment_succeeded', {
        root: null,
        nested: null,
      }),
    });

    await expect(processEvent(stripe)).resolves.toEqual({
      eventId: 'evt_invoice_no_ref',
      type: 'invoice.payment_succeeded',
    });
    expect(stripe.subscriptions.retrieveCalls).toEqual([]);
  });

  it('normalizes and includes subscriptionUpdate for customer.subscription.updated events', async () => {
    const stripe = createStripe({
      event: {
        id: 'evt_sub_updated',
        type: 'customer.subscription.updated',
        data: { object: subscriptionFixture() },
      },
      subscriptionIds: ['sub_123'],
    });

    await expect(processEvent(stripe)).resolves.toEqual({
      eventId: 'evt_sub_updated',
      type: 'customer.subscription.updated',
      subscriptionUpdate: subscriptionUpdateFor('sub_123'),
    });
    expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
  });

  it('throws INVALID_WEBHOOK_PAYLOAD for invalid subscription event payloads', async () => {
    const logger = new FakeLogger();
    const stripe = createStripe({
      event: {
        id: 'evt_bad_payload',
        type: 'customer.subscription.updated',
        data: { object: { id: 123 } },
      },
    });

    await expect(processEvent(stripe, { logger })).rejects.toMatchObject({
      code: 'INVALID_WEBHOOK_PAYLOAD',
    });

    expect(logger.errorCalls).toHaveLength(1);
    const errorCall = logger.errorCalls[0];
    if (errorCall === undefined) {
      throw new Error('Expected Stripe webhook payload error log');
    }
    expect(errorCall.msg).toBe('Invalid Stripe subscription webhook payload');
    expect(errorCall.context).toHaveProperty('error');
    expect(stripe.subscriptions.retrieveCalls).toEqual([]);
  });
  it.each([
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'customer.subscription.paused',
    'customer.subscription.resumed',
    'customer.subscription.trial_will_end',
    'customer.subscription.pending_update_applied',
    'customer.subscription.pending_update_expired',
  ])(
    'normalizes %s events from the live Subscription, stamped with the event time',
    async (type) => {
      const stripe = createStripe({
        event: {
          id: `evt_${type}`,
          type,
          created: 1_700_000_000,
          data: { object: subscriptionFixture() },
        },
        subscriptionIds: ['sub_123'],
      });

      await expect(processEvent(stripe)).resolves.toEqual({
        eventId: `evt_${type}`,
        type,
        occurredAt: new Date(1_700_000_000 * 1000),
        subscriptionUpdate: subscriptionUpdateFor('sub_123'),
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
    },
  );

  it.each([
    'checkout.session.completed',
    'checkout.session.expired',
    'invoice.payment_failed',
    'invoice.payment_succeeded',
    'invoice.payment_action_required',
  ])(
    'retrieves the Subscription referenced at the root of %s events, stamped with the event time',
    async (type) => {
      const stripe = createStripe({
        event: {
          id: `evt_${type}`,
          type,
          created: 1_700_000_000,
          data: { object: { subscription: 'sub_123' } },
        },
        subscriptionIds: ['sub_123'],
      });

      await expect(processEvent(stripe)).resolves.toEqual({
        eventId: `evt_${type}`,
        type,
        occurredAt: new Date(1_700_000_000 * 1000),
        subscriptionUpdate: subscriptionUpdateFor('sub_123'),
        ...(type === 'checkout.session.completed'
          ? { completedSubscriptionCheckout: missingEvidence }
          : {}),
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
    },
  );

  it('retrieves the Subscription from an object-form reference', async () => {
    const stripe = createStripe({
      event: {
        id: 'evt_checkout_object_reference',
        type: 'checkout.session.completed',
        data: { object: { subscription: { id: 'sub_123' } } },
      },
      subscriptionIds: ['sub_123'],
    });

    await expect(processEvent(stripe)).resolves.toEqual({
      eventId: 'evt_checkout_object_reference',
      type: 'checkout.session.completed',
      subscriptionUpdate: subscriptionUpdateFor('sub_123'),
      completedSubscriptionCheckout: missingEvidence,
    });
    expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
  });

  it.each(['invoice.payment_failed', 'checkout.session.completed'])(
    'rejects and logs %s payloads whose subscription reference is malformed',
    async (type) => {
      const logger = new FakeLogger();
      const stripe = createStripe({
        event: {
          id: 'evt_bad_reference',
          type,
          data: { object: { subscription: 123 } },
        },
      });

      await expect(processEvent(stripe, { logger })).rejects.toMatchObject({
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
      expect(logger.errorCalls).toContainEqual({
        context: expect.objectContaining({
          eventId: 'evt_bad_reference',
          type,
        }),
        msg: `Invalid Stripe ${type} webhook payload`,
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual([]);
    },
  );

  it.each(['invoice.payment_failed', 'checkout.session.completed'])(
    'rejects and logs a Subscription retrieved for %s events that fails the schema',
    async (type) => {
      const logger = new FakeLogger();
      const stripe = createStripe({
        event: {
          id: 'evt_bad_subscription',
          type,
          data: { object: { subscription: 'sub_123' } },
        },
        subscriptionIds: ['sub_123'],
      });
      // Stripe always lists at least one item; an empty list fails the schema.
      stripe.setSubscriptionRetrieveOverride((subscription) => ({
        ...subscription,
        items: { data: [] },
      }));

      await expect(processEvent(stripe, { logger })).rejects.toMatchObject({
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
      expect(logger.errorCalls).toContainEqual({
        context: expect.objectContaining({
          eventId: 'evt_bad_subscription',
          type,
          stripeSubscriptionId: 'sub_123',
        }),
        msg: `Invalid Stripe subscription payload retrieved from ${type}`,
      });
    },
  );

  it.each([
    [
      'customer.subscription.updated',
      { ...subscriptionFixture(), metadata: {} },
    ],
    [
      'customer.subscription.created',
      { ...subscriptionFixture(), metadata: {} },
    ],
    ['checkout.session.completed', { subscription: 'sub_123' }],
  ] as const)(
    'rejects and logs %s events whose live Subscription has no metadata.user_id',
    async (type, object) => {
      const logger = new FakeLogger();
      const stripe = createStripe({
        event: { id: 'evt_missing_user', type, data: { object } },
      });
      stripe.seedSubscription({ ...subscriptionFixture(), metadata: {} });

      await expect(processEvent(stripe, { logger })).rejects.toMatchObject({
        code: 'STRIPE_ERROR',
        message: 'Stripe subscription metadata.user_id is required',
      });
      expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
      expect(logger.errorCalls).toContainEqual({
        context: expect.objectContaining({
          eventId: 'evt_missing_user',
          type,
          stripeSubscriptionId: 'sub_123',
          stripeCustomerId: 'cus_123',
        }),
        msg: 'Stripe subscription metadata.user_id is required',
      });
    },
  );
});
