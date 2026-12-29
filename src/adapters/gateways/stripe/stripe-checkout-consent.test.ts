import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_DISCLOSURE_REGISTRY,
  resolveCheckoutDisclosure,
} from '@/lib/checkout-disclosures';
import { createCheckoutRenewalTerms } from '@/lib/pricing-data';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { DAY_MS, MS_PER_SECOND } from '@/src/domain/services';
import { readCompletedSubscriptionCheckout } from './stripe-checkout-consent';
import { normalizeStripeSubscriptionUpdate } from './stripe-subscription-normalizer';
import { stripeSubscriptionSchema } from './stripe-webhook-schemas';

// Error translation for impossible or malformed provider replies. No
// SDK client, Session creation, webhook signature or subscription retrieval.
const userId = crypto.randomUUID();
// Node rejects null instead of coercing an absent registry entry to text.
const sha256Hasher = {
  hash: (text: string) => createHash('sha256').update(text).digest('hex'),
};
const DAY_SECONDS = DAY_MS / MS_PER_SECOND;
const priceIds = { monthly: 'price_monthly', annual: 'price_annual' };
const start = 1_798_286_400;
const terms = createCheckoutRenewalTerms('monthly', null);
const metadata = {
  checkout_variant: 'standard',
  renewal_user_id: userId,
  renewal_plan: 'monthly',
  renewal_amount_cents: String(terms.amountCents),
  renewal_currency: terms.currency,
  renewal_frequency: terms.frequency,
  renewal_disclosure_version: terms.disclosureVersion,
  renewal_terms_version: terms.termsVersion,
  renewal_terms_hash: terms.termsHash,
  renewal_cancellation_method: terms.cancellationMethod,
};
const paid = {
  ...metadata,
  renewal_disclosure_hash: sha256Hasher.hash(terms.disclosureSnapshot),
};

const item = {
  current_period_start: start,
  current_period_end: start + 31 * DAY_SECONDS,
  price: { id: priceIds.monthly },
};

function translate(input: {
  metadata?: Record<string, string>;
  session?: Record<string, unknown>;
  subscription?: Record<string, unknown>;
  item?: Record<string, unknown>;
  created?: number;
  resolve?: typeof resolveCheckoutDisclosure;
}) {
  const logger = new FakeLogger();
  const event = {
    id: 'evt_invalid',
    type: 'checkout.session.completed',
    created: input.created ?? start,
    data: {
      object: {
        id: 'cs_invalid',
        mode: 'subscription',
        customer: 'cus_123',
        client_reference_id: userId,
        subscription: 'sub_123',
        consent: { terms_of_service: 'accepted' },
        metadata: input.metadata ?? paid,
        ...input.session,
      },
    },
  };
  const subscription = stripeSubscriptionSchema.parse({
    id: 'sub_123',
    customer: 'cus_123',
    status: 'active',
    cancel_at_period_end: false,
    start_date: start,
    billing_cycle_anchor: start,
    metadata: { user_id: userId },
    items: { data: [{ ...item, ...input.item }] },
    ...input.subscription,
  });
  const observation = normalizeStripeSubscriptionUpdate({
    subscription,
    type: event.type,
    eventId: event.id,
    priceIds,
    logger,
  });
  const completion = readCompletedSubscriptionCheckout({
    event,
    acceptedAt: new Date(event.created * MS_PER_SECOND),
    retrieved: { subscription, observation },
    logger,
    resolveCheckoutDisclosure: input.resolve ?? resolveCheckoutDisclosure,
    sha256Hasher,
  });
  return { ...completion, warnings: logger.warnCalls };
}

describe('malformed Checkout consent translation', () => {
  it.each(['', 42])(
    'maps an invalid Session ID (%s) to no usable Session',
    (id) => {
      expect(translate({ session: { id } })).toMatchObject({
        sessionId: null,
        consent: { kind: 'unusable', reason: 'consent_evidence_invalid' },
      });
    },
  );

  it.each([
    [{ renewal_plan: 'monthly' }, 'consent_evidence_invalid'],
    [{ checkout_variant: 'standard' }, 'consent_marker_missing'],
  ] as const)(
    'distinguishes an incomplete marker from absent evidence (%j)',
    (fields, reason) => {
      expect(
        translate({ metadata: fields, session: { consent: null } }).consent,
      ).toEqual({
        kind: 'unusable',
        datedTrial: false,
        reason,
      });
    },
  );

  it('translates a payment Session with a subscription into a warning with no sweep target', () => {
    expect(translate({ session: { mode: 'payment' } })).toMatchObject({
      externalCustomerId: null,
      warnings: [
        {
          context: {
            eventId: 'evt_invalid',
            type: 'checkout.session.completed',
            sessionId: 'cs_invalid',
            reason: 'consent_evidence_invalid',
          },
          msg: 'Stripe subscription Checkout completed without usable consent evidence',
        },
      ],
    });
  });

  it('does not mistake a broken expanded Session disclosure for an identity mismatch', () => {
    expect(
      translate({
        session: {
          customer: { id: 'cus_123' },
          subscription: { id: 'sub_123' },
        },
        metadata: { ...paid, renewal_terms_hash: 'a'.repeat(64) },
      }).consent,
    ).toEqual({
      kind: 'unusable',
      datedTrial: false,
      reason: 'consent_disclosure_unverified',
    });
  });

  it('never looks up an undated disclosure when an exact-end marker is missing', () => {
    expect(
      translate({
        metadata: {
          ...paid,
          checkout_variant: 'dated_trial',
          renewal_trial_end: String(start + 7 * DAY_SECONDS),
        },
        subscription: {
          trial_start: start,
          trial_end: start + 7 * DAY_SECONDS,
        },
        resolve: () => {
          throw new Error('No trial date to render');
        },
      }).consent,
    ).toEqual({
      kind: 'unusable',
      datedTrial: true,
      reason: 'consent_trial_end_mismatch',
    });
  });

  it('rejects a full dated trial beginning after service even with a matching offer and markers', () => {
    const trialStart = start + 60 * 60;
    const trialEnd = trialStart + 7 * DAY_SECONDS;
    const exact = createCheckoutRenewalTerms(
      'monthly',
      new Date(trialEnd * MS_PER_SECOND),
    );
    expect(
      translate({
        created: trialStart,
        metadata: {
          ...paid,
          checkout_variant: 'dated_trial',
          renewal_trial_end: String(trialEnd),
          renewal_disclosure_version: exact.disclosureVersion,
          renewal_disclosure_hash: sha256Hasher.hash(exact.disclosureSnapshot),
        },
        subscription: {
          trial_start: trialStart,
          trial_end: trialEnd,
          metadata: { user_id: userId, offered_trial_end: String(trialEnd) },
        },
      }).consent,
    ).toEqual({
      kind: 'unusable',
      datedTrial: true,
      reason: 'consent_period_unverified',
    });
  });

  it('reports a different subscription ID in an otherwise matching reply', () => {
    expect(translate({ subscription: { id: 'sub_other' } }).consent).toEqual({
      kind: 'unusable',
      datedTrial: false,
      reason: 'consent_identity_mismatch',
    });
  });

  it('rejects an ambiguous period when the reply adds an item after the matching plan', () => {
    const extra = { ...item, price: { id: priceIds.annual } };
    expect(
      translate({ subscription: { items: { data: [item, extra] } } }).consent,
    ).toEqual({
      kind: 'unusable',
      datedTrial: false,
      reason: 'consent_period_unverified',
    });
  });

  it('rejects an inconsistent expanded customer reference without a sweep target', () => {
    expect(
      translate({
        session: {
          customer: { id: 'cus_other' },
          subscription: { id: 'sub_123' },
        },
      }),
    ).toMatchObject({
      externalCustomerId: null,
      consent: { kind: 'unusable', reason: 'consent_identity_mismatch' },
    });
  });

  it.each([
    { item: { current_period_start: undefined } },
    { item: { current_period_start: start + 0.5 } },
    { subscription: { trial_start: start } },
    { subscription: { trial_end: start + 1 } },
  ])('translates contradictory paid period fields (%j)', (input) => {
    expect(translate(input).consent).toEqual({
      kind: 'unusable',
      datedTrial: false,
      reason: 'consent_period_unverified',
    });
  });

  it.each([
    {
      ...paid,
      renewal_disclosure_version: 'unregistered',
      renewal_disclosure_hash: sha256Hasher.hash('null'),
    },
    {
      ...metadata,
      renewal_disclosure_version: '2026-09-16',
      renewal_disclosure_snapshot: 'Different.',
    },
    { ...metadata, renewal_disclosure_snapshot: terms.disclosureSnapshot },
  ])(
    'rejects a false digest, wrong inline text or inline data for a hash-only version ($renewal_disclosure_version)',
    (invalid) => {
      expect(translate({ metadata: invalid }).consent).toEqual({
        kind: 'unusable',
        datedTrial: false,
        reason: 'consent_disclosure_unverified',
      });
    },
  );

  it.each([
    ['trial:14', start, start],
    // Even an epoch service start must not turn a null trial start into a date.
    ['trial:7', null, 0],
  ] as const)(
    'rejects inconsistent historical trial markers (%s)',
    (variant, trialStart, serviceStart) => {
      const text = CHECKOUT_DISCLOSURE_REGISTRY['2026-09-16']?.monthly.trial;
      if (!text) throw new Error('Expected the historical trial text');
      const result = translate({
        metadata: {
          ...paid,
          checkout_variant: variant,
          renewal_disclosure_version: '2026-09-16',
          renewal_disclosure_hash: sha256Hasher.hash(text),
        },
        created: serviceStart + 1,
        subscription: {
          start_date: serviceStart,
          trial_start: trialStart,
          trial_end: serviceStart + 7 * DAY_SECONDS,
        },
      });
      expect(result.consent).toEqual({
        kind: 'unusable',
        datedTrial: false,
        reason: 'consent_period_unverified',
      });
    },
  );
});
