import type { TrialPaymentMethodSetupTerminalReason } from '@/src/application/ports/repositories';

/**
 * DEBT-414 F19b: a refused card is final, so the learner is told so, and why.
 * "Didn't keep" covers a card that was already on the subscription as well as
 * one never saved.
 */
export const REFUSED_TRIAL_CARD_NOTICES: Record<
  TrialPaymentMethodSetupTerminalReason,
  string
> = {
  trial_ended:
    'Your trial ended before your card could be saved, so that card was not saved or charged.',
  // The consent on record names the earlier end, so only support can settle it.
  trial_end_changed:
    "Your trial no longer ends at the time you agreed to, so we didn't keep your card. Email support@addictionboards.com for help.",
  trial_cancellation_scheduled:
    "Your trial's cancellation is scheduled, so the card was not saved.",
  subscription_inactive:
    "Your subscription is no longer active, so we didn't keep your card.",
  billing_ownership_mismatch:
    "We couldn't match the card to your subscription, so it was not saved. Email support@addictionboards.com.",
};

/**
 * The notice for a card refused because access had ended. Billing no longer
 * opens then, so Pricing gives it. Every other refusal showed on Billing while
 * the learner still had access, and is out of date once they do not.
 */
export function lateTrialCardNotice(
  reason: TrialPaymentMethodSetupTerminalReason | null | undefined,
): string | null {
  return reason === 'trial_ended' || reason === 'subscription_inactive'
    ? REFUSED_TRIAL_CARD_NOTICES[reason]
    : null;
}
