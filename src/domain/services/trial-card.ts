import { MS_PER_SECOND } from './time-constants';

// DEBT-414 F19b: a card saved on a trial is charged when the trial ends, so
// the last minute is too late to start saving one: the learner must be able
// to tell, before the end, whether they will be charged.
export const TRIAL_CARD_CUTOFF_MS = 60 * MS_PER_SECOND;

/** Whether a card can still be saved on a trial that ends at the given time. */
export function canStillSaveTrialCard(trialEndsAt: Date, now: Date): boolean {
  return now.getTime() + TRIAL_CARD_CUTOFF_MS <= trialEndsAt.getTime();
}
