import type { CheckoutConsent } from '@/lib/pricing-data';
import type { PricingPlan } from '@/lib/routes';

export type PricingBanner = {
  tone: 'error' | 'info';
  message: string;
};

/**
 * DEBT-414 F19b: one plan's trial offer, as the server built it. Its text is
 * the evidence that is recorded, so the browser shows these strings and posts
 * them back; it formats no date and chooses no trial end.
 */
export type PlanTrialOffer = {
  /** ISO 8601: the exact instant the trial ends. */
  trialEndsAt: string;
  /** The server's proof that it displayed this offer to this learner. */
  signature: string;
  disclosureVersion: string;
  consent: CheckoutConsent;
};

export type PlanTrialOffers = Readonly<Record<PricingPlan, PlanTrialOffer>>;
