import type { CheckoutDisclosureResolver } from '@/src/adapters/gateways/stripe/stripe-webhook-processor';
import { formatRenewalNoticeCutoff } from '@/src/application/shared/renewal-notice-email-format';

// DEBT-414 F15: every checkout consent text ever shown, by disclosure version.
//
// A Checkout Session's metadata cannot carry a consent text longer than
// Stripe's 500-character value limit, so a session may carry only the
// disclosure version and the text's SHA-256; the webhook rebuilds the exact
// text from this registry and verifies the hash before recording consent.
//
// Entries are append-only evidence. Never edit a registered text: changing
// the consent copy means registering it under a new disclosure version.
// lib/checkout-disclosures.test.ts pins each text's SHA-256 and requires the
// live copy for the current version to match its entry.

type CheckoutPlan = 'monthly' | 'annual';

type RegisteredDisclosures = Readonly<
  Record<CheckoutPlan, { readonly trial: string; readonly standard: string }>
>;

export const CHECKOUT_DISCLOSURE_REGISTRY: Readonly<
  Record<string, RegisteredDisclosures>
> = {
  // DEBT-414 F15: adds the Terms § 4 cancellation and refund policy.
  '2026-09-28.2': {
    monthly: {
      trial:
        'Plan: Pro Monthly\nTrial: 7 days free; no payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $29 per month, renewing automatically every month until canceled.\nCancel: Before trial ends or your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nI agree that, if I add a payment method, Pro Monthly renews automatically at $29 per month after my trial until I cancel.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
      standard:
        'Plan: Pro Monthly\nBilling: $29 per month, charged today and renewing automatically every month until canceled.\nCancel: Before your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nI agree that Pro Monthly renews automatically at $29 per month until I cancel.\nBy selecting "Subscribe", you authorize recurring monthly charges. Review our Terms of Service and Privacy Policy.',
    },
    annual: {
      trial:
        'Plan: Pro Annual\nTrial: 7 days free; no payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $199 per year, renewing automatically every year until canceled.\nCancel: Before trial ends or your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nI agree that, if I add a payment method, Pro Annual renews automatically at $199 per year after my trial until I cancel.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
      standard:
        'Plan: Pro Annual\nBilling: $199 per year, charged today and renewing automatically every year until canceled.\nCancel: Before your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nI agree that Pro Annual renews automatically at $199 per year until I cancel.\nBy selecting "Subscribe", you authorize recurring annual charges. Review our Terms of Service and Privacy Policy.',
    },
  },
  '2026-09-28': {
    monthly: {
      trial:
        'Plan: Pro Monthly\nTrial: 7 days free; no payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $29 per month, renewing automatically every month until canceled.\nCancel: Before trial ends or your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
      standard:
        'Plan: Pro Monthly\nBilling: $29 per month, charged today and renewing automatically every month until canceled.\nCancel: Before your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nBy selecting "Subscribe", you authorize recurring monthly charges. Review our Terms of Service and Privacy Policy.',
    },
    annual: {
      trial:
        'Plan: Pro Annual\nTrial: 7 days free; no payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $199 per year, renewing automatically every year until canceled.\nCancel: Before trial ends or your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
      standard:
        'Plan: Pro Annual\nBilling: $199 per year, charged today and renewing automatically every year until canceled.\nCancel: Before your next billing date via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nBy selecting "Subscribe", you authorize recurring annual charges. Review our Terms of Service and Privacy Policy.',
    },
  },
  '2026-09-16': {
    monthly: {
      trial:
        'Plan: Pro Monthly\nTrial: 7 days free; no payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $29 per month, renewing automatically every month until canceled.\nCancel: Before trial ends or your next billing date via the Billing page or support@addictionboards.com.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
      standard:
        'Plan: Pro Monthly\nBilling: $29 per month, charged today and renewing automatically every month until canceled.\nCancel: Before your next billing date via the Billing page or support@addictionboards.com.\nBy selecting "Subscribe", you authorize recurring monthly charges. Review our Terms of Service and Privacy Policy.',
    },
    annual: {
      trial:
        'Plan: Pro Annual\nTrial: 7 days free; no payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $199 per year, renewing automatically every year until canceled.\nCancel: Before trial ends or your next billing date via the Billing page or support@addictionboards.com.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
      standard:
        'Plan: Pro Annual\nBilling: $199 per year, charged today and renewing automatically every year until canceled.\nCancel: Before your next billing date via the Billing page or support@addictionboards.com.\nBy selecting "Subscribe", you authorize recurring annual charges. Review our Terms of Service and Privacy Policy.',
    },
  },
  // The original inline offers from #741.
  '2026-08-05': {
    monthly: {
      trial:
        '7-day free trial; no payment method required to start. If you add a payment method before the trial ends, Pro Monthly starts at $29 per month and renews automatically every month until canceled. If you do not add a payment method, the trial ends and you are not charged. Cancel before the next billing date from the Billing page in the app, or contact support@addictionboards.com. By selecting Start 7-day free trial, you agree to these renewal terms if you later add a payment method.',
      standard:
        '$29 is charged when Pro Monthly starts and it renews automatically every month until canceled. Cancel before the next billing date from the Billing page in the app, or contact support@addictionboards.com. By selecting Subscribe Monthly, you authorize recurring monthly charges.',
    },
    annual: {
      trial:
        '7-day free trial; no payment method required to start. If you add a payment method before the trial ends, Pro Annual starts at $199 per year and renews automatically every year until canceled. If you do not add a payment method, the trial ends and you are not charged. Cancel before the next billing date from the Billing page in the app, or contact support@addictionboards.com. By selecting Start 7-day free trial, you agree to these renewal terms if you later add a payment method.',
      standard:
        '$199 is charged when Pro Annual starts and it renews automatically every year until canceled. Cancel before the next billing date from the Billing page in the app, or contact support@addictionboards.com. By selecting Subscribe Annual, you authorize recurring annual charges.',
    },
  },
};

// Historical pairs are independent of today's pricing and Terms. The same
// August disclosure was sold under three successive versions of the Terms.
// In September the Session switched from inline text to its hash.
const septemberOffer = {
  amountCents: { monthly: 2900, annual: 19900 },
  cancellationMethod: 'Billing page in the app or support@addictionboards.com',
  termsHashes: {
    '2026-08-09':
      'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
  },
  allowsInline: false,
} as const;

const CHECKOUT_OFFER_REGISTRY = {
  '2026-09-28.2': septemberOffer,
  '2026-09-28': septemberOffer,
  '2026-09-16': { ...septemberOffer, allowsInline: true },
  '2026-08-05': {
    ...septemberOffer,
    allowsInline: true,
    termsHashes: {
      ...septemberOffer.termsHashes,
      '2026-08-08':
        '58242b58d7e680e8e3211043bc3174b97327d8a091bd61c02a6366b1cb6121da',
      '2026-08-05':
        'e6914e723d963b5342dee652c342fb1f748fa5fcfa8067c8d5cf79248c732eb8',
    },
  },
};

// DEBT-414 F19b: since this version a trial's text names the exact instant the
// trial ends, so its entry is a template: every `{trialEnd}` is replaced with
// that instant. The tests pin each template and several whole rendered texts,
// so neither a template nor the date's own format can change unnoticed. The
// paid text did not change and stays under its version above.
const TRIAL_END_PLACEHOLDER = '{trialEnd}';

type DatedTrialDisclosure = Readonly<Record<CheckoutPlan, string>> & {
  readonly amountCents: Readonly<Record<CheckoutPlan, number>>;
  readonly termsVersion: string;
  readonly termsHash: string;
  readonly cancellationMethod: string;
};

export const DATED_TRIAL_DISCLOSURE_REGISTRY: Readonly<
  Record<string, DatedTrialDisclosure>
> = {
  '2026-12-24': {
    // A late completion must match the terms sold with this version.
    amountCents: { monthly: 2900, annual: 19900 },
    termsVersion: '2026-08-09',
    termsHash:
      'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
    cancellationMethod:
      'Billing page in the app or support@addictionboards.com',
    monthly:
      'Plan: Pro Monthly\nTrial: At least 7 full days free, until {trialEnd}. No payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $29 per month starting {trialEnd}, renewing automatically every month until canceled.\nCancel: Before {trialEnd} to avoid the first charge, or later before your next billing date, via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nI agree that, if I add a payment method, Pro Monthly renews automatically at $29 per month after my trial until I cancel.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
    annual:
      'Plan: Pro Annual\nTrial: At least 7 full days free, until {trialEnd}. No payment method required. Without one, trial ends with no charge.\nAfter trial: If you add a payment method before trial end: $199 per year starting {trialEnd}, renewing automatically every year until canceled.\nCancel: Before {trialEnd} to avoid the first charge, or later before your next billing date, via the Billing page or support@addictionboards.com.\nCancellation and refunds: Cancellation takes effect at the end of the current trial or paid billing period; you keep access until then. Except where the law requires otherwise, payments are non-refundable.\nI agree that, if I add a payment method, Pro Annual renews automatically at $199 per year after my trial until I cancel.\nBy selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
  },
};

/**
 * The text a checkout displayed: a dated trial's needs its end, and an
 * undated one, from before trials had dates, never has one.
 */
export type CheckoutDisclosureQuery = Parameters<CheckoutDisclosureResolver>[0];

function registeredVersion<T>(
  registry: Readonly<Record<string, T>>,
  version: string,
): T | undefined {
  return Object.hasOwn(registry, version) ? registry[version] : undefined;
}

export function resolveCheckoutDisclosure(
  query: CheckoutDisclosureQuery,
): string | null {
  if (query.variant === 'dated_trial') {
    const entry = registeredVersion(
      DATED_TRIAL_DISCLOSURE_REGISTRY,
      query.disclosureVersion,
    );
    if (
      !entry ||
      entry.amountCents[query.plan] !== query.terms.amountCents ||
      entry.termsVersion !== query.terms.termsVersion ||
      entry.termsHash !== query.terms.termsHash ||
      entry.cancellationMethod !== query.terms.cancellationMethod
    ) {
      return null;
    }
    return entry[query.plan].replaceAll(
      TRIAL_END_PLACEHOLDER,
      formatRenewalNoticeCutoff(query.trialEndsAt),
    );
  }
  const offer = registeredVersion(
    CHECKOUT_OFFER_REGISTRY,
    query.disclosureVersion,
  );
  if (
    !offer ||
    (query.inline && !offer.allowsInline) ||
    offer.amountCents[query.plan] !== query.terms.amountCents ||
    offer.cancellationMethod !== query.terms.cancellationMethod ||
    registeredVersion(offer.termsHashes, query.terms.termsVersion) !==
      query.terms.termsHash
  ) {
    return null;
  }
  const texts = registeredVersion(
    CHECKOUT_DISCLOSURE_REGISTRY,
    query.disclosureVersion,
  )?.[query.plan];
  if (!texts) return null;
  return query.variant === 'standard' ? texts.standard : texts.trial;
}
