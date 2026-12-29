import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_DISCLOSURE_REGISTRY,
  resolveCheckoutDisclosure,
} from '@/lib/checkout-disclosures';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { processStripeWebhookEvent } from './stripe-webhook-processor';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const appUserId = crypto.randomUUID();
const priceIds = { monthly: 'price_monthly', annual: 'price_annual' } as const;
const sha256Hasher = new NobleSha256Hasher();

// DEBT-414 F15: a session carries a registered consent text by disclosure
// version and SHA-256 instead of verbatim. The production registry supplies it.
const REGISTERED_VERSION = '2026-09-16';

const start = 1_775_649_600;
const day = 86_400;
const originalEnd = start + 30 * day;
const trialEnd = start + 7 * day;

function registeredText(plan: 'monthly' | 'annual', hasTrial: boolean) {
  const entry = CHECKOUT_DISCLOSURE_REGISTRY[REGISTERED_VERSION]?.[plan];
  if (!entry) throw new Error('Expected a registered consent text.');
  return hasTrial ? entry.trial : entry.standard;
}

const verbatimMetadata = {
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

function processConsentCheckout(
  sessionId: string,
  metadata: Record<string, string>,
  logger: FakeLogger = new FakeLogger(),
  plan: 'monthly' | 'annual' = 'monthly',
) {
  const stripe = new FakeStripeCheckoutClient();
  stripe.setWebhookEvent({
    id: `evt_${sessionId}`,
    type: 'checkout.session.completed',
    created: start,
    data: {
      object: {
        id: sessionId,
        mode: 'subscription',
        customer: 'cus_123',
        client_reference_id: appUserId,
        subscription: 'sub_123',
        consent: { terms_of_service: 'accepted' },
        metadata,
      },
    },
  });
  stripe.seedSubscription({
    id: 'sub_123',
    customer: 'cus_123',
    status: 'active',
    cancel_at_period_end: false,
    start_date: start,
    billing_cycle_anchor: start,
    trial_start: metadata.checkout_variant === 'trial:7' ? start : null,
    trial_end: metadata.checkout_variant === 'trial:7' ? trialEnd : null,
    metadata: { user_id: appUserId },
    items: {
      data: [
        {
          current_period_start: start,
          current_period_end: originalEnd,
          price: { id: priceIds[plan] },
        },
      ],
    },
  });
  return processStripeWebhookEvent({
    stripe,
    webhookSecret: 'whsec_test',
    rawBody: '{}',
    signature: 'sig_test',
    priceIds,
    logger,
    resolveCheckoutDisclosure,
    sha256Hasher,
  });
}

// A consent text longer than Stripe's 500-character metadata limit travels as
// its disclosure version and SHA-256; the webhook rebuilds and verifies it.
describe('processStripeWebhookEvent hash-carried consent text', () => {
  const { renewal_disclosure_snapshot: _verbatim, ...withoutText } =
    verbatimMetadata;
  const hashCarried = {
    ...withoutText,
    renewal_terms_version: '2026-08-09',
    renewal_terms_hash:
      'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
    renewal_disclosure_version: REGISTERED_VERSION,
    renewal_disclosure_hash: sha256Hasher.hash(
      registeredText('monthly', false),
    ),
  };

  it.each([
    { plan: 'monthly', frequency: 'month', hasTrial: false },
    { plan: 'monthly', frequency: 'month', hasTrial: true },
    { plan: 'annual', frequency: 'year', hasTrial: false },
    { plan: 'annual', frequency: 'year', hasTrial: true },
  ] as const)(
    'records the registered $plan text the hash verifies (trial: $hasTrial)',
    async ({ plan, frequency, hasTrial }) => {
      const text = registeredText(plan, hasTrial);
      const logger = new FakeLogger();

      await expect(
        processConsentCheckout(
          'cs_checkout_hashed',
          {
            ...hashCarried,
            checkout_variant: hasTrial ? 'trial:7' : 'standard',
            renewal_plan: plan,
            renewal_frequency: frequency,
            renewal_amount_cents: plan === 'annual' ? '19900' : '2900',
            renewal_disclosure_hash: sha256Hasher.hash(text),
          },
          logger,
          plan,
        ),
      ).resolves.toMatchObject({
        completedSubscriptionCheckout: {
          consent: {
            kind: 'verified',
            evidence: {
              checkoutSessionId: 'cs_checkout_hashed',
              disclosureSnapshot: text,
              disclosureVersion: REGISTERED_VERSION,
              trialEndsAt: hasTrial ? new Date(trialEnd * 1000) : null,
              cancellationDeadline: new Date(
                (hasTrial ? trialEnd : originalEnd) * 1000,
              ),
            },
          },
        },
      });
      expect(logger.warnCalls).toEqual([]);
    },
  );

  it('still records a text carried verbatim', async () => {
    await expect(
      processConsentCheckout('cs_checkout_verbatim', verbatimMetadata),
    ).resolves.toMatchObject({
      completedSubscriptionCheckout: {
        consent: {
          kind: 'verified',
          evidence: {
            disclosureSnapshot: verbatimMetadata.renewal_disclosure_snapshot,
          },
        },
      },
    });
  });

  it.each([
    {
      name: 'the hash does not match the registered text',
      metadata: {
        ...hashCarried,
        renewal_disclosure_hash: sha256Hasher.hash('Other text.'),
      },
    },
    {
      name: 'the version has no registered text',
      metadata: { ...hashCarried, renewal_disclosure_version: '2026-01-01' },
    },
    {
      name: 'the hash is of the text for the other checkout variant',
      metadata: { ...hashCarried, checkout_variant: 'trial:7' },
    },
    {
      name: 'the hash is of the text for the other plan',
      metadata: {
        ...hashCarried,
        renewal_disclosure_hash: sha256Hasher.hash(
          registeredText('annual', false),
        ),
      },
    },
  ])('records no consent and warns when $name', async ({ metadata }) => {
    const logger = new FakeLogger();

    const result = await processConsentCheckout(
      'cs_checkout_unverified',
      metadata,
      logger,
    );

    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'unusable',
      datedTrial: false,
    });
    expect(logger.warnCalls).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          sessionId: 'cs_checkout_unverified',
          reason: 'consent_disclosure_unverified',
        }),
      }),
    ]);
  });

  it.each([
    {
      name: 'carries both the text and a hash',
      metadata: {
        ...verbatimMetadata,
        renewal_disclosure_hash: sha256Hasher.hash(
          verbatimMetadata.renewal_disclosure_snapshot,
        ),
      },
    },
    {
      name: 'carries neither the text nor a hash',
      metadata: withoutText,
    },
    {
      name: 'carries a hash that is not a SHA-256 digest',
      metadata: { ...hashCarried, renewal_disclosure_hash: 'not-a-digest' },
    },
  ])('rejects consent evidence that $name', async ({ metadata }) => {
    const logger = new FakeLogger();

    const result = await processConsentCheckout(
      'cs_checkout_ambiguous',
      metadata,
      logger,
    );

    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'unusable',
      datedTrial: false,
    });
    expect(logger.warnCalls).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          reason: 'consent_evidence_invalid',
        }),
      }),
    ]);
  });
});
