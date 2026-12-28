import {
  CANCELLATION_AND_REFUND_POLICY,
  formatRenewalNoticeCutoff,
} from '@/src/application/shared/renewal-notice-email-format';
import type { SubscriptionPlan } from '@/src/domain/value-objects';
import {
  PLAN_AMOUNT_CENTS,
  SUPPORT_EMAIL,
  TRIAL_DAYS,
} from '@/src/domain/value-objects/commercial-offer';

export const MONTHLY_PLAN_FEATURES = [
  'Access to all questions',
  'Detailed explanations',
  'Progress tracking',
] as const;

export const ANNUAL_PLAN_FEATURES = [
  'Everything in Pro Monthly',
  'Best value',
] as const;

export const TERMS_VERSION = '2026-08-09';
export const TERMS_CONTENT_SHA256 =
  'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f';
export const CANCELLATION_METHOD = `Billing page in the app or ${SUPPORT_EMAIL}`;

// DEBT-414 F19b: the trial texts name the exact instant the trial ends.
export const TRIAL_DISCLOSURE_VERSION = '2026-12-24';
export const TRIAL_PAYMENT_DISCLOSURE_VERSION = '2026-12-24';
export const ANNUAL_RENEWAL_NOTICE_VERSION = '2026-08-05';
// DEBT-414 F02: a monthly subscriber's yearly reminder.
export const MONTHLY_ANNIVERSARY_NOTICE_VERSION = '2026-09-27';
// DEBT-414 F03: a same-day revision of the 2026-09-28 text adds the opt-in.
// It is the paid text's version; a trial has its own above.
const CHECKOUT_DISCLOSURE_VERSION = '2026-09-28.2';

const CENTS_PER_DOLLAR = 100;
const MONTHS_PER_YEAR = 12;
const annualSavingCents =
  MONTHS_PER_YEAR * PLAN_AMOUNT_CENTS.monthly - PLAN_AMOUNT_CENTS.annual;
const trialCta = `Start ${TRIAL_DAYS}-day free trial`;

function displayPrice(cents: number): string {
  return `$${cents / CENTS_PER_DOLLAR}`;
}

const PRICING_PLANS = {
  monthly: {
    name: 'Pro Monthly',
    price: displayPrice(PLAN_AMOUNT_CENTS.monthly),
    period: '/mo',
    amountCents: PLAN_AMOUNT_CENTS.monthly,
    currency: 'usd',
    frequency: 'month',
    disclosureVersion: CHECKOUT_DISCLOSURE_VERSION,
    features: MONTHLY_PLAN_FEATURES,
    trialCta,
  },
  annual: {
    name: 'Pro Annual',
    price: displayPrice(PLAN_AMOUNT_CENTS.annual),
    period: '/yr',
    amountCents: PLAN_AMOUNT_CENTS.annual,
    currency: 'usd',
    frequency: 'year',
    disclosureVersion: CHECKOUT_DISCLOSURE_VERSION,
    savings: `Save ${displayPrice(annualSavingCents)} per year`,
    features: ANNUAL_PLAN_FEATURES,
    trialCta,
  },
} as const;

export type CheckoutConsent = {
  rows: ReadonlyArray<{ label: string; value: string }>;
  // DEBT-414 F03: the separate, unchecked renewal opt-in's label.
  optIn: string;
  sentence: string;
  buttonLabel: string;
};

type PlanPricing = { name: string; price: string; frequency: string };

// DEBT-414 F15: the operative policy, quoted from Terms § 4, next to consent.
const CANCELLATION_AND_REFUNDS_ROW = {
  label: 'Cancellation and refunds',
  value: CANCELLATION_AND_REFUND_POLICY,
};
const CANCELLATION_PATH = `via the Billing page or ${SUPPORT_EMAIL}.`;

function trialCancelRow(trialEnd: string) {
  return {
    label: 'Cancel',
    value: `Before ${trialEnd} to avoid the first charge, or later before your next billing date, ${CANCELLATION_PATH}`,
  };
}

function createStandardConsent(
  plan: SubscriptionPlan,
  pricing: PlanPricing,
): CheckoutConsent {
  return {
    rows: [
      { label: 'Plan', value: pricing.name },
      {
        label: 'Billing',
        value: `${pricing.price} per ${pricing.frequency}, charged today and renewing automatically every ${pricing.frequency} until canceled.`,
      },
      {
        label: 'Cancel',
        value: `Before your next billing date ${CANCELLATION_PATH}`,
      },
      CANCELLATION_AND_REFUNDS_ROW,
    ],
    optIn: `I agree that ${pricing.name} renews automatically at ${pricing.price} per ${pricing.frequency} until I cancel.`,
    sentence: `By selecting "Subscribe", you authorize recurring ${plan} charges. Review our Terms of Service and Privacy Policy.`,
    buttonLabel: 'Subscribe',
  };
}

/**
 * DEBT-414 F19b: a trial's checkout consent, naming the instant the trial
 * ends. That instant is also when a paid plan starts and the last moment to
 * cancel without a charge. Build it on the server: the text is evidence, so
 * the browser shows the string it is given and formats no date itself.
 */
export function createTrialConsent(
  plan: SubscriptionPlan,
  trialEndsAt: Date,
): CheckoutConsent {
  const pricing: PlanPricing = PRICING_PLANS[plan];
  const trialEnd = formatRenewalNoticeCutoff(trialEndsAt);
  return {
    rows: [
      { label: 'Plan', value: pricing.name },
      {
        label: 'Trial',
        value: `At least ${TRIAL_DAYS} full days free, until ${trialEnd}. No payment method required. Without one, trial ends with no charge.`,
      },
      {
        label: 'After trial',
        value: `If you add a payment method before trial end: ${pricing.price} per ${pricing.frequency} starting ${trialEnd}, renewing automatically every ${pricing.frequency} until canceled.`,
      },
      trialCancelRow(trialEnd),
      CANCELLATION_AND_REFUNDS_ROW,
    ],
    optIn: `I agree that, if I add a payment method, ${pricing.name} renews automatically at ${pricing.price} per ${pricing.frequency} after my trial until I cancel.`,
    sentence:
      'By selecting "Start free trial", you agree to these renewal terms. Review our Terms of Service and Privacy Policy.',
    buttonLabel: 'Start free trial',
  };
}

/**
 * DEBT-414 F03b: the trial add-card offer, shown in the same consent dialog
 * as checkout, with its own separate renewal opt-in. F19b: it names the
 * instant the trial ends. Build it on the server, as above.
 */
export function createTrialPaymentConsent(
  plan: SubscriptionPlan,
  trialEndsAt: Date,
): CheckoutConsent {
  const pricing: PlanPricing = PRICING_PLANS[plan];
  const trialEnd = formatRenewalNoticeCutoff(trialEndsAt);
  return {
    rows: [
      { label: 'Plan', value: pricing.name },
      {
        label: 'After trial',
        value: `${pricing.price} per ${pricing.frequency} starting ${trialEnd}, renewing automatically every ${pricing.frequency} until canceled.`,
      },
      {
        label: 'Without a card',
        value: 'Your trial ends and you are not charged.',
      },
      trialCancelRow(trialEnd),
      CANCELLATION_AND_REFUNDS_ROW,
    ],
    optIn: `I agree that ${pricing.name} renews automatically at ${pricing.price} per ${pricing.frequency} when my trial ends, until I cancel.`,
    sentence: `By selecting "Add a card" and completing Stripe, you authorize recurring ${plan} charges after the trial. Review our Terms of Service and Privacy Policy.`,
    buttonLabel: 'Add a card',
  };
}

function createPlanData<Plan extends SubscriptionPlan>(plan: Plan) {
  const pricing = PRICING_PLANS[plan];
  return {
    ...pricing,
    standardConsent: createStandardConsent(plan, pricing),
  };
}

export const PRICING_DATA = {
  monthly: createPlanData('monthly'),
  annual: createPlanData('annual'),
} as const;

export function serializeCheckoutConsent(consent: CheckoutConsent): string {
  return consent.rows
    .map(({ label, value }) => `${label}: ${value}`)
    .concat(consent.optIn, consent.sentence)
    .join('\n');
}

function createRenewalTerms(
  plan: SubscriptionPlan,
  disclosureSnapshot: string,
  disclosureVersion: string,
) {
  const pricing = PRICING_DATA[plan];
  return {
    plan,
    amountCents: pricing.amountCents,
    currency: pricing.currency,
    frequency: pricing.frequency,
    disclosureSnapshot,
    disclosureVersion,
    termsVersion: TERMS_VERSION,
    termsHash: TERMS_CONTENT_SHA256,
    cancellationMethod: CANCELLATION_METHOD,
  };
}

/** The terms of a paid checkout, or of a trial that ends at the given time. */
export function createCheckoutRenewalTerms(
  plan: SubscriptionPlan,
  trialEndsAt: Date | null,
) {
  return trialEndsAt === null
    ? createRenewalTerms(
        plan,
        serializeCheckoutConsent(PRICING_DATA[plan].standardConsent),
        PRICING_DATA[plan].disclosureVersion,
      )
    : createRenewalTerms(
        plan,
        serializeCheckoutConsent(createTrialConsent(plan, trialEndsAt)),
        TRIAL_DISCLOSURE_VERSION,
      );
}

export function createTrialPaymentRenewalTerms(
  plan: SubscriptionPlan,
  trialEndsAt: Date,
) {
  return createRenewalTerms(
    plan,
    serializeCheckoutConsent(createTrialPaymentConsent(plan, trialEndsAt)),
    TRIAL_PAYMENT_DISCLOSURE_VERSION,
  );
}
