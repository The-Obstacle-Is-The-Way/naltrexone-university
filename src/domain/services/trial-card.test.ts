import { describe, expect, it } from 'vitest';
import { canStillSaveTrialCard, TRIAL_CARD_CUTOFF_MS } from './trial-card';

describe('canStillSaveTrialCard', () => {
  const trialEndsAt = new Date('2026-12-31T18:07:00Z');

  it('allows a card until one minute before the trial ends', () => {
    expect(TRIAL_CARD_CUTOFF_MS).toBe(60_000);
    expect(
      canStillSaveTrialCard(trialEndsAt, new Date('2026-12-31T18:06:00Z')),
    ).toBe(true);
  });

  it.each([
    '2026-12-31T18:06:00.001Z',
    '2026-12-31T18:07:00Z',
    '2027-01-01T00:00:00Z',
  ])('refuses a card at %s', (now) => {
    expect(canStillSaveTrialCard(trialEndsAt, new Date(now))).toBe(false);
  });
});
