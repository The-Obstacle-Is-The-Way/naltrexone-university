import type { TrialCardSubscription } from '@/src/application/ports/gateways';
import type { TrialPaymentMethodSetupTerminalReason } from '@/src/application/ports/trial-payment-method-setup-operation-repository';
import { canStillSaveTrialCard } from '@/src/domain/services';
import { isEntitledStatus } from '@/src/domain/value-objects';

export type TrialCardSetupDecision =
  | 'save'
  // An earlier attempt set the card in time and stopped before recording it.
  | 'already_saved'
  | TrialPaymentMethodSetupTerminalReason;

/**
 * DEBT-414 F19b: what a finished add-card page may do to its subscription, as
 * the provider holds it now. The learner accepted a charge at one instant, so
 * a card is saved only on the trial that still ends then, while there is time.
 * Only this flow sets the page's own card as the default, and only after this
 * check, so finding it there means it was saved in time. So does our own note
 * of setting it, which outlasts the learner replacing the card.
 */
export function decideTrialCardSetup(input: {
  subscription: TrialCardSubscription;
  externalPaymentMethodId: string;
  acceptedTrialEndsAt: Date;
  /** An earlier attempt noted that it set the card as the default. */
  savedEarlier: boolean;
  now: Date;
}): TrialCardSetupDecision {
  const { subscription, acceptedTrialEndsAt } = input;
  const alreadySaved = wasTrialCardSaved(input);
  const endsAsAccepted =
    subscription.trialEndsAt?.getTime() === acceptedTrialEndsAt.getTime();

  if (!isEntitledStatus(subscription.status)) return 'subscription_inactive';
  if (subscription.status !== 'inTrial') {
    if (!alreadySaved) return 'trial_ended';
    return endsAsAccepted ? 'already_saved' : 'trial_end_changed';
  }
  if (subscription.cancelAtPeriodEnd) return 'trial_cancellation_scheduled';
  if (!endsAsAccepted) return 'trial_end_changed';
  if (alreadySaved) return 'already_saved';
  return canStillSaveTrialCard(acceptedTrialEndsAt, input.now)
    ? 'save'
    : 'trial_ended';
}

type SavedTrialCardEvidence = {
  subscription: TrialCardSubscription;
  externalPaymentMethodId: string;
  savedEarlier: boolean;
};

function wasTrialCardSaved(input: SavedTrialCardEvidence): boolean {
  return (
    input.savedEarlier ||
    input.subscription.externalDefaultPaymentMethodId ===
      input.externalPaymentMethodId
  );
}

/**
 * Whether a refused card had been saved on a subscription now past its trial.
 * It may then have been charged with no consent on record.
 */
export function mayHaveChargedTrialCard(
  input: SavedTrialCardEvidence,
): boolean {
  return input.subscription.status !== 'inTrial' && wasTrialCardSaved(input);
}
