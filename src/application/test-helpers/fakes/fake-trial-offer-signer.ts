import type {
  TrialOffer,
  TrialOfferSigner,
} from '@/src/application/ports/trial-offer-signer';

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const LANES = 8;

function fnv1a(text: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Protects nothing: anyone can compute this checksum of an offer. It has the
 * real signature's shape, 64 hexadecimal characters, which the checkout
 * controller requires.
 */
export class FakeTrialOfferSigner implements TrialOfferSigner {
  sign(offer: TrialOffer): string {
    const fields = JSON.stringify([
      offer.userId,
      offer.plan,
      offer.amountCents,
      offer.currency,
      offer.frequency,
      offer.disclosureVersion,
      offer.disclosureSnapshot,
      offer.termsVersion,
      offer.termsHash,
      offer.cancellationMethod,
      offer.trialEndsAt.toISOString(),
    ]);
    return Array.from({ length: LANES }, (_, lane) =>
      fnv1a(`${lane}:${fields}`),
    ).join('');
  }

  verify(offer: TrialOffer, signature: string): boolean {
    return signature === this.sign(offer);
  }
}
