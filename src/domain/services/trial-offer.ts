import { TRIAL_DAYS } from '../value-objects/commercial-offer';
import { DAY_MS, MS_PER_SECOND } from './time-constants';

// DEBT-414 F19b: a trial offer names the exact instant the trial ends, and
// the buyer still gets the full trial however long checkout takes. So the
// end is fixed far enough ahead to cover the latest start: the page stays
// open, the request runs, checkout stays open for its whole lifetime, and
// only then does the trial start. Completing at once gives a little over
// one extra day.
const MINUTE_MS = 60 * MS_PER_SECOND;

export const GUARANTEED_TRIAL_MS = TRIAL_DAYS * DAY_MS;
// How long a checkout page can be completed. The provider allows no more.
export const MAX_CHECKOUT_OPEN_MS = DAY_MS;
// A completion submitted as checkout expires may start the trial after it.
export const TRIAL_START_ALLOWANCE_MS = 5 * MINUTE_MS;
// From accepting an offer to the provider creating the checkout, with any
// difference between the two clocks.
export const TRIAL_OFFER_SUBMIT_ALLOWANCE_MS = 5 * MINUTE_MS;
// How long a displayed offer can be accepted, at least.
export const TRIAL_OFFER_OPEN_MS = 50 * MINUTE_MS;

/**
 * The latest instant a checkout for this trial end may expire: a trial that
 * starts by then, or up to the start allowance after it, still runs for the
 * guaranteed time.
 */
export function latestCheckoutExpiry(trialEndsAt: Date): Date {
  return new Date(
    trialEndsAt.getTime() - GUARANTEED_TRIAL_MS - TRIAL_START_ALLOWANCE_MS,
  );
}

/** Whether a checkout opened for this trial end now keeps the guarantee. */
export function canStillOfferTrialEnd(trialEndsAt: Date, now: Date): boolean {
  return (
    now.getTime() + TRIAL_OFFER_SUBMIT_ALLOWANCE_MS + MAX_CHECKOUT_OPEN_MS <=
    latestCheckoutExpiry(trialEndsAt).getTime()
  );
}

/**
 * The end a trial offered now is given: an exact minute, so it reads the same
 * wherever it is shown, and never on the hour, so it is midnight in no time
 * zone it is shown in and its date is the last day to cancel.
 */
export function quoteTrialEnd(now: Date): Date {
  const earliest =
    now.getTime() +
    TRIAL_OFFER_OPEN_MS +
    TRIAL_OFFER_SUBMIT_ALLOWANCE_MS +
    MAX_CHECKOUT_OPEN_MS +
    TRIAL_START_ALLOWANCE_MS +
    GUARANTEED_TRIAL_MS;
  const end = new Date(Math.ceil(earliest / MINUTE_MS) * MINUTE_MS);
  return end.getUTCMinutes() === 0 ? new Date(end.getTime() + MINUTE_MS) : end;
}
