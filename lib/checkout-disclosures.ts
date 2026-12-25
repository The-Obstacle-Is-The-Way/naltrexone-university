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
};

// DEBT-414 F19b: since this version a trial's text names the exact instant the
// trial ends, so its entry is a template: every `{trialEnd}` is replaced with
// that instant. The tests pin each template and several whole rendered texts,
// so neither a template nor the date's own format can change unnoticed. The
// paid text did not change and stays under its version above.
const TRIAL_END_PLACEHOLDER = '{trialEnd}';

export const DATED_TRIAL_DISCLOSURE_REGISTRY: Readonly<
  Record<string, Readonly<Record<CheckoutPlan, string>>>
> = {
  '2026-12-24': {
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
export type CheckoutDisclosureQuery = {
  disclosureVersion: string;
  plan: CheckoutPlan;
} & (
  | { variant: 'standard' | 'undated_trial' }
  | { variant: 'dated_trial'; trialEndsAt: Date }
);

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
    const template = registeredVersion(
      DATED_TRIAL_DISCLOSURE_REGISTRY,
      query.disclosureVersion,
    )?.[query.plan];
    return (
      template?.replaceAll(
        TRIAL_END_PLACEHOLDER,
        formatRenewalNoticeCutoff(query.trialEndsAt),
      ) ?? null
    );
  }
  const texts = registeredVersion(
    CHECKOUT_DISCLOSURE_REGISTRY,
    query.disclosureVersion,
  )?.[query.plan];
  if (!texts) return null;
  return query.variant === 'standard' ? texts.standard : texts.trial;
}
