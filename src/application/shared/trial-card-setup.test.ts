import { describe, expect, it } from 'vitest';
import type { TrialCardSubscription } from '@/src/application/ports/gateways';
import { decideTrialCardSetup } from './trial-card-setup';

const trialEndsAt = new Date('2026-12-31T18:07:00Z');

function decide(
  subscription: Partial<TrialCardSubscription> = {},
  now = new Date('2026-12-28T12:00:00Z'),
  savedEarlier = false,
) {
  return decideTrialCardSetup({
    subscription: {
      status: 'inTrial',
      plan: 'monthly',
      trialEndsAt,
      cancelAtPeriodEnd: false,
      externalDefaultPaymentMethodId: null,
      ...subscription,
    },
    externalPaymentMethodId: 'pm_new',
    acceptedPlan: 'monthly',
    storedPlan: 'monthly',
    acceptedTrialEndsAt: trialEndsAt,
    savedEarlier,
    now,
  });
}

const afterTheTrial = new Date('2027-01-01T12:00:00Z');

// DEBT-414 F19b: what a finished add-card page may still do to the
// subscription, as the provider holds it now.
describe('decideTrialCardSetup', () => {
  it('saves the card on the running trial the learner accepted', () => {
    expect(decide()).toBe('save');
  });

  it('replaces another card on that trial', () => {
    expect(decide({ externalDefaultPaymentMethodId: 'pm_other' })).toBe('save');
  });

  it('saves nothing in the last minute of the trial', () => {
    expect(decide({}, new Date('2026-12-31T18:06:01Z'))).toBe('trial_ended');
  });

  it('saves nothing on a trial that now ends at another time', () => {
    expect(decide({ trialEndsAt: new Date('2027-01-03T18:07:00Z') })).toBe(
      'trial_end_changed',
    );
    expect(decide({ trialEndsAt: null })).toBe('trial_end_changed');
  });

  it('saves nothing on a trial with a scheduled cancellation', () => {
    expect(decide({ cancelAtPeriodEnd: true })).toBe(
      'trial_cancellation_scheduled',
    );
  });

  it.each(['canceled', 'paymentFailed', 'unpaid', 'paused'] as const)(
    'saves nothing on a subscription that is %s',
    (status) => {
      expect(decide({ status })).toBe('subscription_inactive');
    },
  );

  it('saves nothing once a paid period has started without this card', () => {
    expect(decide({ status: 'active' }, afterTheTrial)).toBe('trial_ended');
    expect(
      decide(
        { status: 'active', externalDefaultPaymentMethodId: 'pm_other' },
        afterTheTrial,
      ),
    ).toBe('trial_ended');
  });

  // A first attempt can set the card on time and stop before recording it.
  // The trial then converts on that card, so its consent must be recorded.
  it.each(['active', 'pastDue'] as const)(
    'recognizes a card saved in time when the subscription is already %s',
    (status) => {
      expect(
        decide(
          { status, externalDefaultPaymentMethodId: 'pm_new' },
          afterTheTrial,
        ),
      ).toBe('already_saved');
      // Canceling the paid plan later does not undo what was agreed.
      expect(
        decide(
          {
            status,
            externalDefaultPaymentMethodId: 'pm_new',
            cancelAtPeriodEnd: true,
          },
          afterTheTrial,
        ),
      ).toBe('already_saved');
    },
  );

  // The learner replaced the card after it was charged, so only our own note
  // that it was saved still shows it.
  it('recognizes a card saved in time that has been replaced since', () => {
    const replaced = {
      status: 'active',
      externalDefaultPaymentMethodId: 'pm_other',
    } as const;
    expect(decide(replaced, afterTheTrial, true)).toBe('already_saved');
    expect(
      decide(
        { ...replaced, trialEndsAt: new Date('2026-12-29T09:00:00Z') },
        afterTheTrial,
        true,
      ),
    ).toBe('trial_end_changed');
  });

  // Someone ended the trial early, so the charge came at a time the learner
  // did not agree to.
  it('does not take a charge at another time for the one that was agreed', () => {
    expect(
      decide(
        {
          status: 'active',
          trialEndsAt: new Date('2026-12-29T09:00:00Z'),
          externalDefaultPaymentMethodId: 'pm_new',
        },
        afterTheTrial,
      ),
    ).toBe('trial_end_changed');
  });

  it('recognizes a card saved in time during the last minute of the trial', () => {
    expect(
      decide(
        { externalDefaultPaymentMethodId: 'pm_new' },
        new Date('2026-12-31T18:06:30Z'),
      ),
    ).toBe('already_saved');
  });

  it('does not keep a saved card on a trial that changed since', () => {
    expect(
      decide({
        externalDefaultPaymentMethodId: 'pm_new',
        cancelAtPeriodEnd: true,
      }),
    ).toBe('trial_cancellation_scheduled');
    expect(
      decide({
        externalDefaultPaymentMethodId: 'pm_new',
        trialEndsAt: new Date('2027-01-03T18:07:00Z'),
      }),
    ).toBe('trial_end_changed');
  });
});
