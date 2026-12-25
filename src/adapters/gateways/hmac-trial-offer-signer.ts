import { ApplicationError } from '@/src/application/errors';
import type {
  TrialOffer,
  TrialOfferSigner,
} from '@/src/application/ports/trial-offer-signer';
import {
  createStripeConsentStateSignature,
  isValidStripeConsentStateSignature,
} from './stripe/stripe-consent-state';

// The add-card consent state is signed with the same secret, so an offer
// names what it is for and neither signature can stand in for the other.
const TRIAL_OFFER_PURPOSE = 'trial_offer';

function toSignedFields(offer: TrialOffer): Record<string, string> {
  return {
    purpose: TRIAL_OFFER_PURPOSE,
    user_id: offer.userId,
    plan: offer.plan,
    amount_cents: String(offer.amountCents),
    currency: offer.currency,
    frequency: offer.frequency,
    disclosure_version: offer.disclosureVersion,
    disclosure_snapshot: offer.disclosureSnapshot,
    terms_version: offer.termsVersion,
    terms_hash: offer.termsHash,
    cancellation_method: offer.cancellationMethod,
    trial_ends_at: offer.trialEndsAt.toISOString(),
  };
}

/** DEBT-414 F19b: signs displayed trial offers with CONSENT_STATE_SECRET. */
export class HmacTrialOfferSigner implements TrialOfferSigner {
  constructor(private readonly secret: string | undefined) {}

  sign(offer: TrialOffer): string {
    return createStripeConsentStateSignature(
      toSignedFields(offer),
      this.requireSecret(),
    );
  }

  verify(offer: TrialOffer, signature: string): boolean {
    return isValidStripeConsentStateSignature(
      toSignedFields(offer),
      signature,
      this.requireSecret(),
    );
  }

  private requireSecret(): string {
    if (!this.secret) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial offers cannot be signed: CONSENT_STATE_SECRET is not configured',
      );
    }
    return this.secret;
  }
}
