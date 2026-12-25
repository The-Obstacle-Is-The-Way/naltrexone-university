import { describe, expect, it } from 'vitest';
import { DAY_MS } from './time-constants';
import {
  canStillOfferTrialEnd,
  GUARANTEED_TRIAL_MS,
  latestCheckoutExpiry,
  MAX_CHECKOUT_OPEN_MS,
  quoteTrialEnd,
  TRIAL_OFFER_OPEN_MS,
  TRIAL_OFFER_SUBMIT_ALLOWANCE_MS,
  TRIAL_START_ALLOWANCE_MS,
} from './trial-offer';

const MINUTE_MS = 60_000;

describe('quoteTrialEnd', () => {
  it('ends eight days and one hour after an offer made on an exact minute', () => {
    expect(quoteTrialEnd(new Date('2026-12-25T14:07:00.000Z'))).toEqual(
      new Date('2027-01-02T15:07:00.000Z'),
    );
  });

  it('rounds up to the next exact minute, never down', () => {
    expect(quoteTrialEnd(new Date('2026-12-25T14:07:00.001Z'))).toEqual(
      new Date('2027-01-02T15:08:00.000Z'),
    );
    expect(quoteTrialEnd(new Date('2026-12-25T14:07:59.999Z'))).toEqual(
      new Date('2027-01-02T15:08:00.000Z'),
    );
  });

  // A deadline of midnight leaves the last day to cancel in doubt, so an
  // offer never ends on the hour, which is midnight somewhere it is shown.
  it('never ends on the hour', () => {
    expect(quoteTrialEnd(new Date('2026-12-25T23:00:00.000Z'))).toEqual(
      new Date('2027-01-03T00:01:00.000Z'),
    );
    expect(quoteTrialEnd(new Date('2026-12-25T22:59:30.000Z'))).toEqual(
      new Date('2027-01-03T00:01:00.000Z'),
    );
  });

  it('leaves seven full days after the last moment a checkout may stay open', () => {
    for (let second = 0; second < 7200; second += 7) {
      const now = new Date(Date.UTC(2027, 2, 13, 22, 0, second));
      const end = quoteTrialEnd(now);
      const lastSubmit = now.getTime() + TRIAL_OFFER_OPEN_MS;
      const lastCheckoutExpiry =
        lastSubmit + TRIAL_OFFER_SUBMIT_ALLOWANCE_MS + MAX_CHECKOUT_OPEN_MS;
      const lastTrialStart = lastCheckoutExpiry + TRIAL_START_ALLOWANCE_MS;

      expect(end.getTime() - lastTrialStart).toBeGreaterThanOrEqual(7 * DAY_MS);
      expect(end.getTime() % MINUTE_MS).toBe(0);
      expect(end.getUTCMinutes()).not.toBe(0);
      expect(end.getTime() - now.getTime()).toBeLessThanOrEqual(
        8 * DAY_MS + 62 * MINUTE_MS,
      );
    }
  });
});

describe('latestCheckoutExpiry', () => {
  it('leaves the guaranteed trial and the time a trial may take to start', () => {
    const end = new Date('2027-01-02T15:07:00.000Z');

    expect(end.getTime() - latestCheckoutExpiry(end).getTime()).toBe(
      GUARANTEED_TRIAL_MS + TRIAL_START_ALLOWANCE_MS,
    );
    expect(GUARANTEED_TRIAL_MS).toBe(604_800_000);
  });
});

describe('canStillOfferTrialEnd', () => {
  const end = new Date('2027-01-02T15:07:00.000Z');
  const lastMoment = new Date(
    latestCheckoutExpiry(end).getTime() -
      MAX_CHECKOUT_OPEN_MS -
      TRIAL_OFFER_SUBMIT_ALLOWANCE_MS,
  );

  it('accepts an offer from the moment it is made until its last moment', () => {
    expect(
      canStillOfferTrialEnd(end, new Date('2026-12-25T14:07:00.000Z')),
    ).toBe(true);
    expect(lastMoment).toEqual(new Date('2026-12-25T14:57:00.000Z'));
    expect(canStillOfferTrialEnd(end, lastMoment)).toBe(true);
  });

  it('refuses it one millisecond later', () => {
    expect(canStillOfferTrialEnd(end, new Date(lastMoment.getTime() + 1))).toBe(
      false,
    );
  });
});
