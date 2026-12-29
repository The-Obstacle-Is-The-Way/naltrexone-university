import { describe, expect, it } from 'vitest';
import { createTestRenewalTerms } from '@/src/application/test-helpers/renewal-terms';
import { createTestWebhookSubscriptionUpdate } from '@/src/application/test-helpers/webhook-event-results';
import { DAY_MS } from '@/src/domain/services';
import {
  type CheckoutConsentFacts,
  decideCheckoutConsent,
} from './checkout-consent';

const userId = crypto.randomUUID();
const startedAt = new Date('2026-12-26T12:00:00Z');
const deadline = new Date('2027-01-26T12:00:00Z');
const trialEnd = new Date(startedAt.getTime() + 7 * DAY_MS);
const { disclosureSnapshot, ...terms } = createTestRenewalTerms();
const subscription = createTestWebhookSubscriptionUpdate({
  userId,
  startedAt,
  currentPeriodEnd: deadline,
});
const offer = {
  ...terms,
  checkoutSessionId: 'cs_sale',
  userId,
  externalCustomerId: subscription.externalCustomerId,
  externalSubscriptionId: subscription.externalSubscriptionId,
};
const paid = {
  kind: 'paid',
  currentPeriodStart: new Date(startedAt),
  hasTrialDates: false,
} as const;
const historical = {
  kind: 'undated_trial',
  registeredDuration: true,
  startedAt: new Date(startedAt),
  endsAt: trialEnd,
} as const;
const dated = {
  kind: 'dated_trial',
  startedAt: new Date(startedAt),
  endsAt: new Date(trialEnd.getTime() + 60_000),
} as const;
const facts = {
  offer,
  clientReferenceId: userId,
  subscription,
  acceptedAt: startedAt,
  disclosureSnapshot,
  itemCount: 1,
  period: paid,
} satisfies CheckoutConsentFacts;

function decide(changes: Partial<CheckoutConsentFacts> = {}) {
  return decideCheckoutConsent({ ...facts, ...changes });
}

const refusedPeriod = {
  kind: 'unusable',
  reason: 'consent_period_unverified',
  datedTrial: false,
};

describe('Checkout consent for the original subscription period', () => {
  it.each(['monthly', 'annual'] as const)(
    'accepts a matching %s offer at the start of service',
    (plan) => {
      const { disclosureSnapshot: text, ...terms } =
        createTestRenewalTerms(plan);
      const sale = { ...offer, ...terms };
      expect(
        decide({
          offer: sale,
          disclosureSnapshot: text,
          subscription: { ...subscription, plan },
        }),
      ).toEqual({
        kind: 'verified',
        evidence: {
          ...sale,
          disclosureSnapshot: text,
          acceptedAt: startedAt,
          trialEndsAt: null,
          cancellationDeadline: deadline,
        },
      });
    },
  );

  it.each([
    ['buyer', { userId: crypto.randomUUID() }],
    ['customer', { externalCustomerId: 'cus_other' }],
    ['subscription', { externalSubscriptionId: 'sub_other' }],
    ['plan', { plan: 'annual' }],
    ['frequency', { frequency: 'year' }],
  ] as const)('refuses an offer for a different %s', (_label, change) => {
    expect(decide({ offer: { ...offer, ...change } })).toEqual({
      kind: 'unusable',
      reason: 'consent_identity_mismatch',
      datedTrial: false,
    });
  });

  it('requires the Session reference to agree with the subscription buyer', () => {
    expect(
      decide({ clientReferenceId: crypto.randomUUID(), period: dated }),
    ).toEqual({
      kind: 'unusable',
      reason: 'consent_identity_mismatch',
      datedTrial: true,
    });
  });

  it('requires a verified registered disclosure', () => {
    expect(decide({ disclosureSnapshot: null })).toEqual({
      kind: 'unusable',
      reason: 'consent_disclosure_unverified',
      datedTrial: false,
    });
  });

  it.each([
    ['a missing acceptance time', { acceptedAt: undefined }],
    [
      'acceptance before service',
      { acceptedAt: new Date(startedAt.getTime() - 1) },
    ],
    ['acceptance at the deadline', { acceptedAt: deadline }],
    ['another item', { itemCount: 2 }],
    ['no items', { itemCount: 0 }],
    [
      'a paid offer with trial dates',
      { period: { ...paid, hasTrialDates: true } },
    ],
    [
      'a trial status',
      { subscription: { ...subscription, status: 'inTrial' } },
    ],
  ] as const)('refuses a paid deadline with %s', (_label, change) => {
    expect(decide(change)).toEqual(refusedPeriod);
  });

  it.each([
    ['a missing start', null],
    ['an earlier start', new Date(startedAt.getTime() - 1)],
    ['a later start at acceptance', new Date(startedAt.getTime() + 1)],
    ['a start at the end', deadline],
    ['a start after the end', new Date(deadline.getTime() + 1)],
  ] as const)(
    'rejects %s for the current paid period',
    (_label, currentPeriodStart) => {
      expect(
        decide({
          acceptedAt: new Date(startedAt.getTime() + 1),
          period: { ...paid, currentPeriodStart },
        }),
      ).toEqual(refusedPeriod);
    },
  );

  it('keeps signed fields for comparison only when a later period hides the original deadline', () => {
    const currentPeriodEnd = new Date('2027-02-26T12:00:00Z');
    const result = decide({
      subscription: { ...subscription, currentPeriodEnd },
      period: { ...paid, currentPeriodStart: deadline },
    });
    expect(result).toEqual({
      kind: 'unusable',
      reason: 'consent_paid_period_advanced',
      datedTrial: false,
      currentPeriodStart: deadline,
      offer: {
        ...offer,
        disclosureSnapshot,
        acceptedAt: startedAt,
        trialEndsAt: null,
      },
    });
    expect(result).not.toHaveProperty('offer.cancellationDeadline');
  });

  it('identifies an unverified exact trial end even if its text cannot be resolved', () => {
    expect(
      decide({ period: { ...dated, endsAt: null }, disclosureSnapshot: null }),
    ).toEqual({
      kind: 'unusable',
      datedTrial: true,
      reason: 'consent_trial_end_mismatch',
    });
  });

  it.each([
    ['missing trial', { startedAt: null, endsAt: null }],
    ['missing start', { startedAt: null }],
    ['missing end', { endsAt: null }],
    ['short trial', { endsAt: new Date(trialEnd.getTime() - 1) }],
    ['extended trial', { endsAt: new Date(trialEnd.getTime() + 1) }],
    ['unregistered duration', { registeredDuration: false }],
  ] as const)(
    'refuses to infer a historical trial with %s',
    (_label, change) => {
      expect(decide({ period: { ...historical, ...change } })).toEqual(
        refusedPeriod,
      );
    },
  );

  for (const period of [historical, dated]) {
    const datedTrial = period.kind === 'dated_trial';
    it(`keeps the original ${period.kind} end after conversion`, () => {
      expect(decide({ period })).toEqual({
        kind: 'verified',
        evidence: {
          ...offer,
          disclosureSnapshot,
          acceptedAt: startedAt,
          trialEndsAt: period.endsAt,
          cancellationDeadline: period.endsAt,
        },
      });
    });
    it(`refuses a ${period.kind} that started after service`, () => {
      const later = (date: Date) => new Date(date.getTime() + 1);
      expect(
        decide({
          period: {
            ...period,
            startedAt: later(startedAt),
            endsAt: later(period.endsAt),
          },
          acceptedAt: later(startedAt),
        }),
      ).toEqual({ ...refusedPeriod, datedTrial });
    });
    it(`refuses a ${period.kind} accepted at the trial end`, () => {
      expect(decide({ period, acceptedAt: period.endsAt })).toEqual({
        ...refusedPeriod,
        datedTrial,
      });
    });
  }
});
