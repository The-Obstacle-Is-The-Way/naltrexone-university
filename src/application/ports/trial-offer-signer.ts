import type { RenewalTermsSnapshot } from './gateways';

/**
 * The exact trial offer one buyer was shown: every term of it, the text
 * included, and the instant the trial ends.
 */
export type TrialOffer = RenewalTermsSnapshot & {
  userId: string; // internal UUID
  trialEndsAt: Date;
};

/**
 * Proves an offer posted back by a browser is one this app displayed to that
 * buyer. The server rebuilds the offer from its own current terms, so an end
 * date it never offered, or terms that changed since, fail verification.
 */
export interface TrialOfferSigner {
  sign(offer: TrialOffer): string;
  verify(offer: TrialOffer, signature: string): boolean;
}
