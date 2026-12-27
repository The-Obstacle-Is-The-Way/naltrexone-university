import { GUARANTEED_TRIAL_MS, MS_PER_SECOND } from '@/src/domain/services';

// DEBT-414 F19b: a trial sold with an exact end names it, in Unix seconds, on
// the Checkout Session beside the hash of the text that showed it, and on the
// Subscription, so neither can be mistaken for a trial sold without one.
export const DATED_TRIAL_CHECKOUT_VARIANT = 'dated_trial';
export const SESSION_TRIAL_END_METADATA_KEY = 'renewal_trial_end';
export const SUBSCRIPTION_TRIAL_END_METADATA_KEY = 'offered_trial_end';

export function stripeSeconds(instant: Date): number {
  return Math.floor(instant.getTime() / MS_PER_SECOND);
}

type SubscriptionTrial = {
  trial_start?: number | null | undefined;
  trial_end?: number | null | undefined;
  metadata?: Record<string, string> | undefined;
};

/** Whether either record says the trial was sold with an exact end. */
export function wasSoldWithExactTrialEnd(
  sessionMetadata: Record<string, unknown>,
  subscription: SubscriptionTrial,
): boolean {
  return (
    sessionMetadata.checkout_variant === DATED_TRIAL_CHECKOUT_VARIANT ||
    sessionMetadata[SESSION_TRIAL_END_METADATA_KEY] !== undefined ||
    subscription.metadata?.[SUBSCRIPTION_TRIAL_END_METADATA_KEY] !== undefined
  );
}

/**
 * The trial end the Session names, if Stripe holds that very trial: the same
 * end on the Subscription and in the marker it was sold with, at least the
 * guaranteed time after the trial started. Null otherwise.
 */
export function verifiedTrialEnd(
  sessionTrialEnd: string | undefined,
  subscription: SubscriptionTrial,
): Date | null {
  const { trial_start: start, trial_end: end } = subscription;
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    sessionTrialEnd !== String(end) ||
    subscription.metadata?.[SUBSCRIPTION_TRIAL_END_METADATA_KEY] !==
      sessionTrialEnd ||
    end - start < GUARANTEED_TRIAL_MS / MS_PER_SECOND
  ) {
    return null;
  }
  return new Date(end * MS_PER_SECOND);
}
