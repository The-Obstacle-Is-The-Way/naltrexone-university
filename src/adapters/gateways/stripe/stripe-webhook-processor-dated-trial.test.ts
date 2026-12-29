import { describe, expect, it } from 'vitest';
import { resolveCheckoutDisclosure } from '@/lib/checkout-disclosures';
import { createCheckoutRenewalTerms } from '@/lib/pricing-data';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { GUARANTEED_TRIAL_MS, MS_PER_SECOND } from '@/src/domain/services';
import { processStripeWebhookEvent } from './stripe-webhook-processor';
import {
  FakeStripeCheckoutClient,
  type SeededSubscription,
} from './test-helpers/fake-stripe-checkout-client';

const DISCLOSURE_VERSION = '2026-12-24';
const OLDER_DISCLOSURE_VERSION = '2026-09-28.2';
const appUserId = crypto.randomUUID();
const priceIds = { monthly: 'price_monthly', annual: 'price_annual' } as const;
const sha256Hasher = new NobleSha256Hasher();
const trialEndsAt = new Date('2027-01-02T21:15:00.000Z');
const trialEnd = trialEndsAt.getTime() / MS_PER_SECOND;
const sevenDays = GUARANTEED_TRIAL_MS / MS_PER_SECOND;
const HOUR = 3_600;

function datedText(
  plan: 'monthly' | 'annual' = 'monthly',
  end: Date = trialEndsAt,
): string {
  const text = resolveCheckoutDisclosure({
    disclosureVersion: DISCLOSURE_VERSION,
    plan,
    variant: 'dated_trial',
    trialEndsAt: end,
    terms: createCheckoutRenewalTerms(plan, end),
  });
  if (text === null) throw new Error('Expected a registered trial text.');
  return text;
}

function olderTrialText(): string {
  const text = resolveCheckoutDisclosure({
    disclosureVersion: OLDER_DISCLOSURE_VERSION,
    plan: 'monthly',
    variant: 'undated_trial',
    terms: createCheckoutRenewalTerms('monthly', null),
  });
  if (text === null) throw new Error('Expected a registered older text.');
  return text;
}

const monthlyTerms = createCheckoutRenewalTerms('monthly', trialEndsAt);
const datedMetadata: Record<string, string> = {
  checkout_variant: 'dated_trial',
  renewal_trial_end: String(trialEnd),
  renewal_user_id: appUserId,
  renewal_plan: 'monthly',
  renewal_amount_cents: '2900',
  renewal_currency: 'usd',
  renewal_frequency: 'month',
  renewal_disclosure_hash: sha256Hasher.hash(datedText()),
  renewal_disclosure_version: DISCLOSURE_VERSION,
  renewal_terms_version: monthlyTerms.termsVersion,
  renewal_terms_hash: monthlyTerms.termsHash,
  renewal_cancellation_method:
    'Billing page in the app or support@addictionboards.com',
};

function without(
  metadata: Record<string, string>,
  key: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(metadata).filter(([name]) => name !== key),
  );
}

const datedSubscription: Partial<SeededSubscription> = {
  status: 'trialing',
  trial_start: trialEnd - sevenDays - HOUR,
  trial_end: trialEnd,
  metadata: { user_id: appUserId, offered_trial_end: String(trialEnd) },
};

// Processes the completion of a trial checkout whose subscription Stripe
// reports as given.
function complete(
  input: {
    metadata?: Record<string, string>;
    subscription?: Partial<SeededSubscription>;
    session?: Record<string, unknown>;
    plan?: 'monthly' | 'annual';
    periodEnd?: number;
    acceptedAt?: number;
  } = {},
  logger = new FakeLogger(),
) {
  const stripe = new FakeStripeCheckoutClient();
  stripe.setWebhookEvent({
    id: 'evt_dated_trial',
    type: 'checkout.session.completed',
    created: input.acceptedAt ?? trialEnd - sevenDays - HOUR,
    data: {
      object: {
        id: 'cs_dated_trial',
        mode: 'subscription',
        customer: 'cus_123',
        client_reference_id: appUserId,
        subscription: 'sub_123',
        consent: { terms_of_service: 'accepted' },
        metadata: input.metadata ?? datedMetadata,
        ...input.session,
      },
    },
  });
  stripe.seedSubscription({
    id: 'sub_123',
    customer: 'cus_123',
    cancel_at_period_end: false,
    start_date: trialEnd - sevenDays - HOUR,
    billing_cycle_anchor: trialEnd,
    items: {
      data: [
        {
          current_period_end: input.periodEnd ?? trialEnd,
          price: { id: priceIds[input.plan ?? 'monthly'] },
        },
      ],
    },
    status: 'trialing',
    ...datedSubscription,
    ...input.subscription,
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

// DEBT-414 F19b: the text a trial buyer accepted names the exact end, so the
// evidence is recorded only when Stripe holds that same end, at least seven
// full days after the trial started.
describe('processStripeWebhookEvent for a trial sold with an exact end', () => {
  it.each(['monthly', 'annual'] as const)(
    'records the %s text and end the buyer was shown',
    async (plan) => {
      const terms = createCheckoutRenewalTerms(plan, trialEndsAt);
      await expect(
        complete({
          plan,
          metadata: {
            ...datedMetadata,
            renewal_plan: plan,
            renewal_amount_cents: String(terms.amountCents),
            renewal_frequency: plan === 'monthly' ? 'month' : 'year',
            renewal_disclosure_hash: sha256Hasher.hash(datedText(plan)),
          },
        }),
      ).resolves.toMatchObject({
        completedSubscriptionCheckout: {
          consent: {
            kind: 'verified',
            evidence: {
              checkoutSessionId: 'cs_dated_trial',
              ...terms,
              disclosureSnapshot: datedText(plan),
              disclosureVersion: DISCLOSURE_VERSION,
              trialEndsAt,
              cancellationDeadline: trialEndsAt,
            },
          },
        },
      });
    },
  );

  // Stripe can deliver a completion days late, once a paid period has begun.
  it('records the trial end, not the current period end, when the report is late', async () => {
    const result = await complete({
      subscription: { status: 'active' },
      periodEnd: trialEnd + 30 * 24 * HOUR,
    });

    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'verified',
      evidence: { trialEndsAt, cancellationDeadline: trialEndsAt },
    });
  });

  it('identifies a conflict between the signed end and the running trial', async () => {
    const result = await complete({
      subscription: { trial_end: trialEnd + 1 },
    });
    expect(result.completedSubscriptionCheckout?.consent).toEqual({
      kind: 'unusable',
      datedTrial: true,
      reason: 'consent_trial_end_mismatch',
    });
  });

  it('accepts a trial of exactly seven days', async () => {
    const result = await complete({
      acceptedAt: trialEnd - sevenDays,
      subscription: {
        trial_start: trialEnd - sevenDays,
        start_date: trialEnd - sevenDays,
      },
    });

    expect(result.completedSubscriptionCheckout?.consent.kind).toBe('verified');
  });

  const inlineText = {
    ...without(datedMetadata, 'renewal_disclosure_hash'),
    renewal_disclosure_snapshot: datedText(),
  };
  const undatedMarker = { user_id: appUserId };

  it.each<[string, Parameters<typeof complete>[0]]>([
    [
      'an annual disclosure carries the monthly amount',
      {
        plan: 'annual',
        metadata: {
          ...datedMetadata,
          renewal_plan: 'annual',
          renewal_frequency: 'year',
          renewal_disclosure_hash: sha256Hasher.hash(datedText('annual')),
        },
      },
    ],
    [
      'the Terms hash differs from the offer',
      { metadata: { ...datedMetadata, renewal_terms_hash: 'a'.repeat(64) } },
    ],
    [
      'the Terms version differs from the offer',
      { metadata: { ...datedMetadata, renewal_terms_version: '2026-08-05' } },
    ],
    [
      'the cancellation method differs from the offer',
      { metadata: { ...datedMetadata, renewal_cancellation_method: 'Phone' } },
    ],
    [
      'the markers agree on the wrong second despite a valid hash for the actual end',
      {
        metadata: { ...datedMetadata, renewal_trial_end: String(trialEnd + 1) },
        subscription: {
          metadata: {
            user_id: appUserId,
            offered_trial_end: String(trialEnd + 1),
          },
        },
      },
    ],
    [
      'the hash is of the text for another end',
      {
        metadata: {
          ...datedMetadata,
          renewal_disclosure_hash: sha256Hasher.hash(
            datedText('monthly', new Date(trialEndsAt.getTime() + 60_000)),
          ),
        },
      },
    ],
    [
      'the Session names no end',
      { metadata: without(datedMetadata, 'renewal_trial_end') },
    ],
    [
      'the Session writes the end another way',
      { metadata: { ...datedMetadata, renewal_trial_end: `0${trialEnd}` } },
    ],
    [
      'the Session names an end no date can hold',
      {
        metadata: { ...datedMetadata, renewal_trial_end: '9999999999999999' },
      },
    ],
    [
      'the Session claims to be a trial from before exact ends',
      {
        metadata: {
          ...without(datedMetadata, 'renewal_trial_end'),
          checkout_variant: 'trial:7',
        },
      },
    ],
    // The older text and hash are genuine, so only the subscription's own
    // record of an exact end shows that they are not what was sold.
    [
      'the Session carries genuine evidence from before exact ends',
      {
        metadata: {
          ...without(datedMetadata, 'renewal_trial_end'),
          checkout_variant: 'trial:7',
          renewal_disclosure_version: OLDER_DISCLOSURE_VERSION,
          renewal_disclosure_hash: sha256Hasher.hash(olderTrialText()),
        },
      },
    ],
    [
      'an older kind of Session names an end',
      { metadata: { ...datedMetadata, checkout_variant: 'trial:7' } },
    ],
    [
      'the trial starts after service',
      { subscription: { trial_start: trialEnd - sevenDays } },
    ],
    [
      'acceptance precedes service',
      { acceptedAt: trialEnd - sevenDays - HOUR - 1 },
    ],
    ['acceptance falls on the trial end', { acceptedAt: trialEnd }],
    ['the Session carries the text without its hash', { metadata: inlineText }],
    [
      'Stripe ends the trial later',
      { subscription: { trial_end: trialEnd + 1 } },
    ],
    [
      'the trial started less than seven days before its end',
      { subscription: { trial_start: trialEnd - sevenDays + 1 } },
    ],
    [
      'Stripe reports no trial',
      { subscription: { trial_start: null, trial_end: null } },
    ],
    [
      'the subscription does not say it was sold with an exact end',
      { subscription: { metadata: undatedMarker } },
    ],
    [
      'the subscription names another end',
      {
        subscription: {
          metadata: {
            ...undatedMarker,
            offered_trial_end: String(trialEnd + 60),
          },
        },
      },
    ],
    [
      'the Session belongs to another buyer',
      { session: { client_reference_id: crypto.randomUUID() } },
    ],
    [
      'the Session carries no consent evidence at all',
      { metadata: {}, session: { consent: null } },
    ],
  ])(
    'keeps the subscription, records no consent and reports it when %s',
    async (_label, input) => {
      const logger = new FakeLogger();

      const result = await complete(input, logger);

      expect(result.subscriptionUpdate).toMatchObject({
        externalSubscriptionId: 'sub_123',
      });
      expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
        kind: 'unusable',
        datedTrial: true,
        reason: expect.any(String),
      });
      expect(logger.warnCalls).toHaveLength(1);
    },
  );

  it('reports an older trial without usable evidence separately from a dated trial', async () => {
    const result = await complete({
      metadata: {
        ...without(datedMetadata, 'renewal_trial_end'),
        checkout_variant: 'trial:7',
      },
      subscription: { metadata: undatedMarker },
    });

    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'unusable',
      datedTrial: false,
    });
  });
});
