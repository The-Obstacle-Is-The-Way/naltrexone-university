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
 * check, so finding it there means it was saved in time.
 */
export function decideTrialCardSetup(input: {
  subscription: TrialCardSubscription;
  externalPaymentMethodId: string;
  acceptedTrialEndsAt: Date;
  now: Date;
}): TrialCardSetupDecision {
  const { subscription, acceptedTrialEndsAt } = input;
  const alreadySaved =
    subscription.externalDefaultPaymentMethodId ===
    input.externalPaymentMethodId;

  if (!isEntitledStatus(subscription.status)) return 'subscription_inactive';
  if (subscription.status !== 'inTrial') {
    return alreadySaved ? 'already_saved' : 'trial_ended';
  }
  if (subscription.cancelAtPeriodEnd) return 'trial_cancellation_scheduled';
  if (subscription.trialEndsAt?.getTime() !== acceptedTrialEndsAt.getTime()) {
    return 'trial_end_changed';
  }
  if (alreadySaved) return 'already_saved';
  return canStillSaveTrialCard(acceptedTrialEndsAt, input.now)
    ? 'save'
    : 'trial_ended';
}
