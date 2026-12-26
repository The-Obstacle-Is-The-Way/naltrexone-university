import { describe, expect, it } from 'vitest';
import type { TrialCardSubscription } from '@/src/application/ports/gateways';
import { FakePaymentGateway } from '@/src/application/test-helpers/fakes';
import { createTestWebhookTrialSetupCompletion } from '@/src/application/test-helpers/webhook-event-results';
import { processStripeWebhook } from './stripe-webhook-controller';
import {
  createStripeWebhookTestHarness,
  seedPendingTrialSetupOperation,
  seedTrialOwnership,
} from './test-helpers/stripe-webhook-controller-harness';

// The day after the setup Session was accepted, with the trial still running.
const duringTheTrial = new Date('2026-08-07T12:00:00Z');

const convertedOnAnotherCard = {
  trialCardSubscription: {
    status: 'active',
    externalDefaultPaymentMethodId: 'pm_other',
  },
  stored: {
    status: 'active',
    currentPeriodEnd: new Date('2026-09-13T12:00:00Z'),
  },
  now: new Date('2026-08-14T12:00:00Z'),
} as const;

// DEBT-414 F19b: the learner agreed to a charge at one instant, on a trial
// still running. What Stripe holds now decides, since our row can be behind.
describe('processStripeWebhook trial payment-method setup on a changed trial', () => {
  const accepted = createTestWebhookTrialSetupCompletion({
    sessionId: 'cs_setup_late',
    userId: crypto.randomUUID(),
  });

  async function saveCardWithoutConsent({
    setupOperations,
  }: ReturnType<typeof createStripeWebhookTestHarness>): Promise<void> {
    const claim = { sessionId: accepted.sessionId, claimId: 'first-delivery' };
    await setupOperations.claim({
      ...claim,
      claimedAt: duringTheTrial,
      staleBefore: duringTheTrial,
    });
    await setupOperations.markPaymentMethodAttached({
      ...claim,
      stripePaymentMethodId: accepted.stripePaymentMethodId,
      attachedAt: duringTheTrial,
    });
    await setupOperations.markSubscriptionDefaultSet({
      ...claim,
      selectedAt: duringTheTrial,
    });
  }

  async function complete(input: {
    trialCardSubscription?: Partial<TrialCardSubscription>;
    stored?: Parameters<typeof seedTrialOwnership>[2];
    now?: Date;
    /** An earlier delivery saved the card and stopped before its consent. */
    savedEarlier?: boolean;
    /** A subscription update commits while the Stripe read is in flight. */
    planChangesDuringRead?: boolean;
  }) {
    class SetupGateway extends FakePaymentGateway {
      override async readTrialCardSubscription(request: {
        externalSubscriptionId: string;
      }): Promise<TrialCardSubscription> {
        const subscription = await super.readTrialCardSubscription(request);
        if (
          input.planChangesDuringRead &&
          this.trialCardSubscriptionInputs.length === 1
        ) {
          await seedTrialOwnership(harness, accepted, {
            ...input.stored,
            plan: 'annual',
            expectedVersion:
              await harness.subscriptions.findObservationVersionByUserId(
                accepted.userId,
              ),
          });
        }
        return subscription;
      }
    }
    const paymentGateway = new SetupGateway({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: {
        eventId: 'evt_setup_late',
        type: 'checkout.session.completed',
        trialPaymentMethodSetupCompletion: accepted,
      },
      ...(input.trialCardSubscription
        ? { trialCardSubscription: input.trialCardSubscription }
        : {}),
    });
    const harness = createStripeWebhookTestHarness({
      paymentGateway,
      now: () => input.now ?? duringTheTrial,
    });
    await seedTrialOwnership(harness, accepted, input.stored);
    await seedPendingTrialSetupOperation(harness.setupOperations, accepted);
    if (input.savedEarlier) await saveCardWithoutConsent(harness);
    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });
    return { harness, paymentGateway };
  }

  it.each([
    [
      'the trial has become a paid plan on another card',
      'trial_ended',
      {
        trialCardSubscription: {
          status: 'active' as const,
          externalDefaultPaymentMethodId: 'pm_other',
        },
        now: new Date('2026-08-14T12:00:00Z'),
      },
    ],
    [
      'less than a minute of the trial is left',
      'trial_ended',
      { now: new Date('2026-08-13T11:59:01Z') },
    ],
    [
      'Stripe has changed the plan but the local trial still shows the accepted plan',
      'billing_ownership_mismatch',
      { trialCardSubscription: { plan: 'annual' as const } },
    ],
    [
      'Stripe no longer has a single recognized price for the trial',
      'billing_ownership_mismatch',
      { trialCardSubscription: { plan: null } },
    ],
    [
      'only the local plan has changed',
      'billing_ownership_mismatch',
      { stored: { plan: 'annual' as const } },
    ],
    [
      'the trial now ends at another time',
      'trial_end_changed',
      {
        trialCardSubscription: {
          trialEndsAt: new Date('2026-08-15T12:00:00Z'),
        },
      },
    ],
    [
      'our own row has another trial end',
      'trial_end_changed',
      { stored: { currentPeriodEnd: new Date('2026-08-15T12:00:00Z') } },
    ],
    [
      'a cancellation has not reached us yet',
      'trial_cancellation_scheduled',
      { trialCardSubscription: { cancelAtPeriodEnd: true } },
    ],
    [
      'the trial was canceled and we have not heard',
      'subscription_inactive',
      { trialCardSubscription: { status: 'canceled' as const } },
    ],
  ])(
    'saves no card and records no consent when %s',
    {
      meta: {
        ruleProof: {
          file: 'src/adapters/controllers/stripe-webhook-controller-trial-setup-changed-trial.test.ts',
          title: 'saves no card and records no consent when %s',
        },
      },
    },
    async (_case, terminalReason, input) => {
      const { harness, paymentGateway } = await complete(input);

      expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
      expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
      expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
      await expect(
        harness.setupOperations.findBySessionId('cs_setup_late'),
      ).resolves.toMatchObject({ status: 'terminal', terminalReason });
      expect(harness.renewalConsents.snapshot()).toEqual([]);
      expect(harness.renewalNoticeDeliveries.snapshot()).toEqual([]);
      // Nothing was charged to the card, so no person has to act.
      expect(harness.acknowledgment.operationalAlerts.raised).toEqual([]);
    },
  );

  // A first attempt set the card and stopped before recording it. By now the
  // card may have been charged on terms nobody agreed to, so the card goes, no
  // consent is claimed, and a person is told to refund it.
  it.each([
    [
      'the trial was ended early and charged',
      'trial_end_changed',
      {
        trialCardSubscription: {
          status: 'active' as const,
          trialEndsAt: new Date('2026-08-10T09:00:00Z'),
        },
        stored: {
          status: 'active' as const,
          currentPeriodEnd: new Date('2026-09-10T09:00:00Z'),
        },
      },
    ],
    [
      'the paid plan has already been canceled',
      'subscription_inactive',
      { trialCardSubscription: { status: 'canceled' as const } },
    ],
    [
      'our own row already shows it canceled',
      'subscription_inactive',
      {
        trialCardSubscription: { status: 'canceled' as const },
        stored: { status: 'canceled' as const },
      },
    ],
  ])(
    'alerts a person when a refused card was already in use: %s',
    async (_case, terminalReason, input) => {
      const { harness, paymentGateway } = await complete({
        ...input,
        trialCardSubscription: {
          ...input.trialCardSubscription,
          externalDefaultPaymentMethodId: accepted.stripePaymentMethodId,
        },
        now: new Date('2026-08-14T12:00:00Z'),
      });

      await expect(
        harness.setupOperations.findBySessionId('cs_setup_late'),
      ).resolves.toMatchObject({ status: 'terminal', terminalReason });
      expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
      expect(harness.renewalConsents.snapshot()).toEqual([]);
      expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
        { kind: 'trial_consent_unusable', count: 1 },
      ]);
    },
  );

  // The learner replaced the card after the trial converted on it. Stripe no
  // longer shows it, but the charge was made and was agreed to.
  it('records the consent of a card saved in time and replaced since', async () => {
    const { harness, paymentGateway } = await complete({
      ...convertedOnAnotherCard,
      savedEarlier: true,
    });

    expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({ trialEndsAt: accepted.trialEndsAt }),
    ]);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([]);
  });

  it('does not recover paid consent for another customer even when the plan also changed', async () => {
    const { harness, paymentGateway } = await complete({
      ...convertedOnAnotherCard,
      trialCardSubscription: { status: 'active', plan: 'annual' },
      stored: {
        ...convertedOnAnotherCard.stored,
        plan: 'annual',
        stripeCustomerId: 'cus_other',
      },
      savedEarlier: true,
    });
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('keeps consent and alerts when a paid plan update lands during the Stripe read', async () => {
    const { harness, paymentGateway } = await complete({
      ...convertedOnAnotherCard,
      savedEarlier: true,
      planChangesDuringRead: true,
    });

    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        plan: accepted.plan,
        amountCents: accepted.amountCents,
        setupSessionId: accepted.sessionId,
      }),
    ]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([]);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('still refuses a saved card when a running trial changes plan during the Stripe read', async () => {
    const { harness, paymentGateway } = await complete({
      savedEarlier: true,
      now: new Date('2026-08-08T12:00:00Z'),
      planChangesDuringRead: true,
    });

    expect(harness.renewalConsents.snapshot()).toEqual([]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([]);
  });

  it.each([
    ['different', 'annual', 'monthly', false],
    ['also changed locally', 'annual', 'annual', true],
    ['different only locally', 'monthly', 'annual', true],
    ['unrecognized', null, 'monthly', true],
  ] as const)(
    'keeps the original consent and alerts when the paid plan is %s',
    {
      meta: {
        ruleProof: {
          file: 'src/adapters/controllers/stripe-webhook-controller-trial-setup-changed-trial.test.ts',
          title:
            'keeps the original consent and alerts when the paid plan is %s',
        },
      },
    },
    async (_case, plan, storedPlan, replaced) => {
      const { harness, paymentGateway } = await complete({
        ...convertedOnAnotherCard,
        trialCardSubscription: {
          status: 'active',
          plan,
          externalDefaultPaymentMethodId: replaced
            ? 'pm_other'
            : accepted.stripePaymentMethodId,
        },
        stored: { ...convertedOnAnotherCard.stored, plan: storedPlan },
        savedEarlier: replaced,
      });

      expect(harness.renewalConsents.snapshot()).toEqual([
        expect.objectContaining({
          userId: accepted.userId,
          setupSessionId: accepted.sessionId,
          plan: accepted.plan,
          amountCents: accepted.amountCents,
          trialEndsAt: accepted.trialEndsAt,
        }),
      ]);
      await expect(
        harness.setupOperations.findBySessionId(accepted.sessionId),
      ).resolves.toMatchObject({ status: 'completed', terminalReason: null });
      expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
      expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
      expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([]);
      expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
        { kind: 'trial_consent_unusable', count: 1 },
      ]);
    },
  );

  it('alerts a person when the replaced card was charged at another time', async () => {
    const { harness } = await complete({
      ...convertedOnAnotherCard,
      trialCardSubscription: {
        ...convertedOnAnotherCard.trialCardSubscription,
        trialEndsAt: new Date('2026-08-10T09:00:00Z'),
      },
      savedEarlier: true,
    });

    await expect(
      harness.setupOperations.findBySessionId('cs_setup_late'),
    ).resolves.toMatchObject({
      status: 'terminal',
      terminalReason: 'trial_end_changed',
    });
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  // A first attempt set the card in time and stopped before recording it.
  // The trial converted on that card, so the charge needs its consent.
  it('records the consent of a card saved in time, without saving it again', async () => {
    const { harness, paymentGateway } = await complete({
      trialCardSubscription: {
        status: 'active',
        externalDefaultPaymentMethodId: accepted.stripePaymentMethodId,
      },
      stored: {
        status: 'active',
        currentPeriodEnd: new Date('2026-09-13T12:00:00Z'),
        cancelAtPeriodEnd: true,
      },
      now: new Date('2026-08-14T12:00:00Z'),
    });

    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([]);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_late'),
    ).resolves.toMatchObject({
      status: 'completed',
      stripePaymentMethodId: accepted.stripePaymentMethodId,
      paymentMethodAttachedAt: expect.any(Date),
      subscriptionDefaultSetAt: expect.any(Date),
    });
    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        setupSessionId: 'cs_setup_late',
        trialEndsAt: accepted.trialEndsAt,
        cancellationDeadline: accepted.trialEndsAt,
      }),
    ]);
    expect(harness.renewalNoticeDeliveries.snapshot()).toHaveLength(1);
  });
});
