import { SUPPORT_EMAIL } from '@/lib/support';
import type { TrialPaymentMethodSetupTerminalReason } from '@/src/application/ports/repositories';

export const TRIAL_CARD_WINDOW_CLOSED =
  'It’s too late to add a card to this trial.';

/**
 * DEBT-414 F19b: a refused card is final, so the learner is told so, and why.
 * "Didn't keep" covers a card that was already on the subscription as well as
 * one never saved.
 */
export const REFUSED_TRIAL_CARD_NOTICES: Record<
  TrialPaymentMethodSetupTerminalReason,
  string
> = {
  // This includes the final minute, while the trial is still running.
  trial_ended: 'Your card arrived too late for this trial. We didn’t keep it.',
  // The consent on record names the earlier end, so only support can settle it.
  trial_end_changed: `Your trial's end was changed from the time you agreed to, so we didn't keep your card. Email ${SUPPORT_EMAIL} for help.`,
  trial_cancellation_scheduled:
    "Your trial's cancellation is scheduled, so the card was not saved.",
  subscription_inactive:
    "Your subscription is no longer active, so we didn't keep your card.",
  billing_ownership_mismatch: `We couldn't match the card to your subscription, so it was not saved. Email ${SUPPORT_EMAIL}.`,
};

/**
 * The notice for Pricing, since Billing no longer opens once access has ended.
 * Only a scheduled cancellation is out of date by then: it has happened.
 */
export function lateTrialCardNotice(
  reason: TrialPaymentMethodSetupTerminalReason | null | undefined,
): string | null {
  return reason && reason !== 'trial_cancellation_scheduled'
    ? REFUSED_TRIAL_CARD_NOTICES[reason]
    : null;
}
