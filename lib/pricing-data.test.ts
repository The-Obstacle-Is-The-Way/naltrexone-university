import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { privacyContent } from '@/app/(marketing)/privacy/privacy-content';
import { termsContent } from '@/app/(marketing)/terms/terms-content';
import paidConsentRuling from '@/docs/policies/legal/consent-rulings/f03-consent-ruling-data.json';
import trialConsentRuling from '@/docs/policies/legal/consent-rulings/f19b-consent-ruling-data.json';
import {
  ANNUAL_RENEWAL_NOTICE_VERSION,
  CANCELLATION_METHOD,
  createCheckoutRenewalTerms,
  createTrialConsent,
  createTrialPaymentConsent,
  createTrialPaymentRenewalTerms,
  MONTHLY_ANNIVERSARY_NOTICE_VERSION,
  PRICING_DATA,
  TERMS_CONTENT_SHA256,
  TERMS_VERSION,
  TRIAL_DISCLOSURE_VERSION,
  TRIAL_PAYMENT_DISCLOSURE_VERSION,
} from '@/lib/pricing-data';
import { SUPPORT_EMAIL as pageSupport } from '@/lib/support';
import {
  CANCELLATION_AND_REFUND_POLICY,
  RENEWAL_NOTICE_BUSINESS_CONTACT,
  RENEWAL_NOTICE_REPLY_TO,
  RENEWAL_NOTICE_SUPPORT_EMAIL,
} from '@/src/application/shared/renewal-notice-email-format';
import { DAY_MS } from '@/src/domain/services/time-constants';
import { GUARANTEED_TRIAL_MS } from '@/src/domain/services/trial-offer';
import {
  PLAN_AMOUNT_CENTS,
  SUPPORT_EMAIL,
  TRIAL_DAYS,
} from '@/src/domain/value-objects/commercial-offer';

describe('the published offer', () => {
  it('prices both plans and computes the saving against twelve monthly payments', () => {
    for (const plan of ['monthly', 'annual'] as const) {
      expect(PRICING_DATA[plan].amountCents).toBe(PLAN_AMOUNT_CENTS[plan]);
      expect(PRICING_DATA[plan].price).toBe(
        `$${PLAN_AMOUNT_CENTS[plan] / 100}`,
      );
    }
    const saving =
      (12 * PLAN_AMOUNT_CENTS.monthly - PLAN_AMOUNT_CENTS.annual) / 100;
    expect(PRICING_DATA.annual.savings).toBe(`Save $${saving} per year`);
  });

  it('grants the trial advertised on both plans', () => {
    expect(GUARANTEED_TRIAL_MS).toBe(TRIAL_DAYS * DAY_MS);
    for (const plan of Object.values(PRICING_DATA)) {
      expect(plan.trialCta).toBe(`Start ${TRIAL_DAYS}-day free trial`);
    }
  });

  it('matches both price and trial statements in the adopted Terms', () => {
    const monthly = `${PRICING_DATA.monthly.price} per month`;
    const annual = `${PRICING_DATA.annual.price} per year`;
    expect(
      termsContent.bodyMarkdown.match(/\$[\d.]+ per (?:month|year)/g),
    ).toEqual([monthly, annual, monthly, annual]);
    const trial = `${TRIAL_DAYS}-day free trial`;
    expect(termsContent.bodyMarkdown.match(/\d+-day free trial/g)).toEqual([
      trial,
      trial,
    ]);
  });

  it('dates the adopted Terms by their version in UTC', () => {
    expect(termsContent.effectiveDate).toBe(
      new Intl.DateTimeFormat('en-US', {
        dateStyle: 'long',
        timeZone: 'UTC',
      }).format(new Date(TERMS_VERSION)),
    );
  });

  it('publishes one support address on the site, legal pages and renewal mail', () => {
    expect(pageSupport).toBe(SUPPORT_EMAIL);
    expect(CANCELLATION_METHOD).toContain(SUPPORT_EMAIL);
    expect(RENEWAL_NOTICE_REPLY_TO).toBe(SUPPORT_EMAIL);
    expect(RENEWAL_NOTICE_SUPPORT_EMAIL).toBe(SUPPORT_EMAIL);
    expect(RENEWAL_NOTICE_BUSINESS_CONTACT).toContain(SUPPORT_EMAIL);
    expect(termsContent.bodyMarkdown.split(SUPPORT_EMAIL).length - 1).toBe(7);
    expect(privacyContent.bodyMarkdown.split(SUPPORT_EMAIL).length - 1).toBe(5);
  });
});

const TRIAL_ENDS_AT = new Date(trialConsentRuling.trialEndExample.instant);

function withTrialEnd<T>(ruling: T): T {
  return JSON.parse(
    JSON.stringify(ruling).replaceAll(
      trialConsentRuling.trialEndPlaceholder,
      trialConsentRuling.trialEndExample.text,
    ),
  );
}

// ROSCA / NY GBL § 527-a: the renewal disclosure must accurately describe the
// simple cancellation mechanism. The app's actual path is the "Billing" nav
// item (ROUTES.APP_BILLING → Stripe billing portal); there is no
// "Account Settings" surface in the app, so naming one would misdescribe the
// cancellation method in consumer-facing legal copy.
describe('PRICING_DATA renewal disclosures', () => {
  const disclosures = [
    [
      'monthly.trialDisclosure',
      createCheckoutRenewalTerms('monthly', TRIAL_ENDS_AT).disclosureSnapshot,
    ],
    [
      'monthly.standardDisclosure',
      createCheckoutRenewalTerms('monthly', null).disclosureSnapshot,
    ],
    [
      'monthly.trialPaymentDisclosure',
      createTrialPaymentRenewalTerms('monthly', TRIAL_ENDS_AT)
        .disclosureSnapshot,
    ],
    [
      'annual.trialDisclosure',
      createCheckoutRenewalTerms('annual', TRIAL_ENDS_AT).disclosureSnapshot,
    ],
    [
      'annual.standardDisclosure',
      createCheckoutRenewalTerms('annual', null).disclosureSnapshot,
    ],
    [
      'annual.trialPaymentDisclosure',
      createTrialPaymentRenewalTerms('annual', TRIAL_ENDS_AT)
        .disclosureSnapshot,
    ],
  ] as const;

  it.each(disclosures)(
    '%s names the real cancellation path (Billing page), not a nonexistent surface',
    (_name, disclosure) => {
      expect(disclosure).toContain('Billing page');
      expect(disclosure).not.toContain('Account Settings');
    },
  );

  it.each(disclosures)(
    '%s names the support contact as a cancellation fallback',
    (_name, disclosure) => {
      expect(disclosure).toContain('support@addictionboards.com');
    },
  );

  // DEBT-414 F15: the operative cancellation and refund policy sits next to
  // every consent, quoted from Terms § 4. Checkout Sessions carry these texts
  // by hash (lib/checkout-disclosures.ts), so their length is not bounded by
  // Stripe's 500-character metadata values.
  it.each(disclosures)(
    '%s states the cancellation and refund policy',
    (_name, disclosure) => {
      expect(disclosure).toContain(CANCELLATION_AND_REFUND_POLICY);
    },
  );

  it('quotes each clause of the policy from Terms § 4', () => {
    const terms = termsContent.bodyMarkdown.replaceAll('**', '');
    for (const clause of CANCELLATION_AND_REFUND_POLICY.split(/(?<=\.) /)) {
      expect(terms).toContain(clause.replace(/\.$/, ''));
    }
  });

  it('pins machine-readable renewal terms to the rendered disclosure and Terms version', () => {
    expect(CANCELLATION_METHOD).toBe(
      'Billing page in the app or support@addictionboards.com',
    );
    expect(PRICING_DATA.monthly).toMatchObject({
      amountCents: 2900,
      currency: 'usd',
      frequency: 'month',
      disclosureVersion: '2026-09-28.2',
    });
    expect(PRICING_DATA.annual).toMatchObject({
      amountCents: 19900,
      currency: 'usd',
      frequency: 'year',
      disclosureVersion: '2026-09-28.2',
    });
    expect(TERMS_VERSION).toBe('2026-08-09');
    expect(TERMS_CONTENT_SHA256).toBe(
      'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
    );
    expect(TERMS_CONTENT_SHA256).toBe(
      createHash('sha256').update(termsContent.bodyMarkdown).digest('hex'),
    );
  });

  it.each(['monthly', 'annual'] as const)(
    'records the exact approved %s paid consent text and version',
    (plan) => {
      const ruling = paidConsentRuling.cases.find(
        (entry) => entry.plan === plan && !entry.trial,
      );
      const consent = PRICING_DATA[plan].standardConsent;

      expect(ruling).toBeDefined();
      expect(consent.rows).toEqual(ruling?.rows);
      // DEBT-414 F03: the separate renewal opt-in, recorded verbatim.
      expect(consent.optIn).toBe(ruling?.optIn);
      expect(consent.sentence).toBe(ruling?.sentence);
      expect(consent.buttonLabel).toBe(ruling?.button);
      expect(createCheckoutRenewalTerms(plan, null)).toMatchObject({
        plan,
        disclosureSnapshot: ruling?.snapshot,
        disclosureVersion: paidConsentRuling.disclosureVersion,
        termsVersion: TERMS_VERSION,
        termsHash: TERMS_CONTENT_SHA256,
        cancellationMethod: CANCELLATION_METHOD,
      });
    },
  );

  // DEBT-414 F19b: a trial's consent names the instant it ends.
  it.each(['monthly', 'annual'] as const)(
    'records the exact approved %s trial consent text, its end date included',
    (plan) => {
      const ruling = withTrialEnd(trialConsentRuling.trialConsents[plan]);
      const consent = createTrialConsent(plan, TRIAL_ENDS_AT);

      expect(consent.rows).toEqual(ruling.rows);
      expect(consent.optIn).toBe(ruling.optIn);
      expect(consent.sentence).toBe(ruling.sentence);
      expect(consent.buttonLabel).toBe(ruling.button);
      expect(TRIAL_DISCLOSURE_VERSION).toBe(
        trialConsentRuling.disclosureVersion,
      );
      expect(createCheckoutRenewalTerms(plan, TRIAL_ENDS_AT)).toMatchObject({
        plan,
        disclosureSnapshot: ruling.snapshot,
        disclosureVersion: TRIAL_DISCLOSURE_VERSION,
        termsVersion: TERMS_VERSION,
        termsHash: TERMS_CONTENT_SHA256,
        cancellationMethod: CANCELLATION_METHOD,
      });
    },
  );

  // DEBT-414 F03b: the add-card offer is structured consent with its own
  // separate opt-in, shown in the same dialog as checkout; F19b dates it.
  it.each(['monthly', 'annual'] as const)(
    'records the exact approved %s add-card consent, its end date included',
    (plan) => {
      const ruling = withTrialEnd(
        trialConsentRuling.trialPaymentConsents[plan],
      );
      const consent = createTrialPaymentConsent(plan, TRIAL_ENDS_AT);

      expect(consent.rows).toEqual(ruling.rows);
      expect(consent.optIn).toBe(ruling.optIn);
      expect(consent.sentence).toBe(ruling.sentence);
      expect(consent.buttonLabel).toBe(ruling.button);
      expect(TRIAL_PAYMENT_DISCLOSURE_VERSION).toBe(
        trialConsentRuling.trialPaymentDisclosureVersion,
      );
      expect(createTrialPaymentRenewalTerms(plan, TRIAL_ENDS_AT)).toEqual({
        plan,
        amountCents: PRICING_DATA[plan].amountCents,
        currency: 'usd',
        frequency: PRICING_DATA[plan].frequency,
        disclosureSnapshot: ruling.snapshot,
        disclosureVersion: TRIAL_PAYMENT_DISCLOSURE_VERSION,
        termsVersion: TERMS_VERSION,
        termsHash: TERMS_CONTENT_SHA256,
        cancellationMethod: CANCELLATION_METHOD,
      });
    },
  );

  // A trial from before this change ends at any second, and the add-card
  // terms state that exact instant.
  it('states the seconds of a trial that does not end on a minute', () => {
    const consent = createTrialPaymentConsent(
      'monthly',
      new Date('2027-01-02T21:15:42.000Z'),
    );

    expect(consent.rows).toContainEqual({
      label: 'After trial',
      value:
        '$29 per month starting January 2, 2027 at 9:15:42 PM UTC (4:15:42 PM EST, 1:15:42 PM PST), renewing automatically every month until canceled.',
    });
  });

  it('keeps the annual-notice version independent of checkout consent', () => {
    expect(ANNUAL_RENEWAL_NOTICE_VERSION).toBe('2026-08-05');
    expect(ANNUAL_RENEWAL_NOTICE_VERSION).not.toBe(
      PRICING_DATA.annual.disclosureVersion,
    );
  });

  // DEBT-414 F02: the monthly subscriber's yearly reminder has its own
  // disclosure version, so its wording can change without re-queuing the
  // annual notices.
  it('versions the monthly anniversary reminder separately', () => {
    expect(MONTHLY_ANNIVERSARY_NOTICE_VERSION).toBe('2026-09-27');
    expect(MONTHLY_ANNIVERSARY_NOTICE_VERSION).not.toBe(
      ANNUAL_RENEWAL_NOTICE_VERSION,
    );
  });
});
