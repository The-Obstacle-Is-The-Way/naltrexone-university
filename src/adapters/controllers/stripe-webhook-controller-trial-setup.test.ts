import { describe, expect, it } from 'vitest';
import type { WebhookEventResult } from '@/src/application/ports/gateways';
import {
  FakePaymentGateway,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import {
  createTestWebhookTrialSetupCompletion,
  createTestWebhookTrialSetupExpiration,
} from '@/src/application/test-helpers/webhook-event-results';
import { processStripeWebhook } from './stripe-webhook-controller';
import {
  createRollbackAwareStripeWebhookTestHarness,
  createWebhookPaymentGateway,
  createStripeWebhookTestHarness as createWebhookTestHarness,
  type StripeWebhookTestHarness,
  type StripeWebhookTestHarnessOptions,
  seedPendingTrialSetupOperation,
  seedTrialOwnership,
  type TrialSetupCompletion,
} from './test-helpers/stripe-webhook-controller-harness';

// The day after the setup Session was accepted, with the trial still running.
const duringTheTrial = new Date('2026-08-07T12:00:00Z');

function createStripeWebhookTestHarness(
  overrides: StripeWebhookTestHarnessOptions,
): StripeWebhookTestHarness {
  return createWebhookTestHarness({ now: () => duringTheTrial, ...overrides });
}

class LookupFailingSetupOperationRepository extends FakeTrialPaymentMethodSetupOperationRepository {
  override async findBySessionId(): Promise<never> {
    throw new Error('setup operation lookup failed');
  }
}

describe('processStripeWebhook trial payment-method setup', () => {
  it('saves the card on the running trial and records consent to its exact end', async () => {
    const userId = crypto.randomUUID();
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_123',
      userId,
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: completion,
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    await seedTrialOwnership(harness, completion);
    const pending = await seedPendingTrialSetupOperation(
      harness.setupOperations,
      completion,
    );

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(paymentGateway.trialCardSubscriptionInputs).toEqual([
      { externalSubscriptionId: 'sub_123' },
    ]);
    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([
      {
        sessionId: 'cs_setup_123',
        externalPaymentMethodId: 'pm_123',
        externalCustomerId: 'cus_123',
      },
    ]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([
      {
        sessionId: 'cs_setup_123',
        externalPaymentMethodId: 'pm_123',
        externalSubscriptionId: 'sub_123',
      },
    ]);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_123'),
    ).resolves.toMatchObject({
      status: 'completed',
      stripePaymentMethodId: 'pm_123',
      paymentMethodAttachedAt: expect.any(Date),
      subscriptionDefaultSetAt: expect.any(Date),
      completedAt: expect.any(Date),
    });
    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        userId,
        setupSessionId: 'cs_setup_123',
        checkoutSessionId: null,
        externalSubscriptionId: 'sub_123',
        disclosureSnapshot: pending.disclosureSnapshot,
        trialEndsAt: completion.trialEndsAt,
        cancellationDeadline: completion.trialEndsAt,
        acceptedAt: completion.acceptedAt,
      }),
    ]);
  });

  it('marks a signed expired setup Session without attaching a payment method', async () => {
    const expiredAt = new Date('2026-08-07T12:00:00Z');
    const expiration = createTestWebhookTrialSetupExpiration({
      sessionId: 'cs_setup_expired',
      userId: crypto.randomUUID(),
      expiredAt,
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_expired',
      type: 'checkout.session.expired',
      trialPaymentMethodSetupExpiration: expiration,
    });
    const { deps, setupOperations } = createStripeWebhookTestHarness({
      paymentGateway,
    });
    await seedPendingTrialSetupOperation(setupOperations, expiration);

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    await expect(
      setupOperations.findBySessionId('cs_setup_expired'),
    ).resolves.toMatchObject({ status: 'expired', expiredAt });
    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
  });

  it('warns when an expiration arrives after the setup operation completed', async () => {
    const expiration = createTestWebhookTrialSetupExpiration({
      sessionId: 'cs_setup_completed',
      userId: crypto.randomUUID(),
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_expired_after_completion',
      type: 'checkout.session.expired',
      trialPaymentMethodSetupExpiration: expiration,
    });
    const { deps, logger, setupOperations } = createStripeWebhookTestHarness({
      paymentGateway,
    });
    await seedPendingTrialSetupOperation(setupOperations, expiration);
    await setupOperations.claim({
      sessionId: 'cs_setup_completed',
      claimId: 'claim_completed',
      claimedAt: new Date('2026-08-07T11:59:00Z'),
      staleBefore: new Date(0),
    });
    await setupOperations.markCompleted({
      sessionId: 'cs_setup_completed',
      claimId: 'claim_completed',
      completedAt: new Date('2026-08-07T11:59:30Z'),
    });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    await expect(
      setupOperations.findBySessionId('cs_setup_completed'),
    ).resolves.toMatchObject({ status: 'completed', expiredAt: null });
    expect(logger.warnCalls).toContainEqual({
      context: {
        eventId: 'evt_setup_expired_after_completion',
        sessionId: 'cs_setup_completed',
        operationStatus: 'completed',
      },
      msg: 'Trial payment-method setup expiration did not transition the operation',
    });
  });

  it('fails closed when the accepted snapshot differs from the pending operation', async () => {
    const pendingTerms = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_123',
      userId: crypto.randomUUID(),
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_mismatch',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: { ...pendingTerms, amountCents: 9999 },
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    await seedTrialOwnership(harness, pendingTerms);
    await seedPendingTrialSetupOperation(harness.setupOperations, pendingTerms);

    await expect(
      processStripeWebhook(harness.deps, {
        rawBody: 'raw',
        signature: 'sig',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
  });

  it('reports a missing setup operation before evaluating its snapshot', async () => {
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_missing',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: createTestWebhookTrialSetupCompletion({
        sessionId: 'cs_setup_missing',
        userId: crypto.randomUUID(),
      }),
    });
    const { deps } = createStripeWebhookTestHarness({ paymentGateway });

    await expect(
      processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Trial payment-method setup operation is missing',
    });
  });

  it('preserves an injected setup-operation repository subclass inside staged transactions', async () => {
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_lookup_failure',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: createTestWebhookTrialSetupCompletion({
        sessionId: 'cs_setup_lookup_failure',
        userId: crypto.randomUUID(),
      }),
    });
    const { deps } = createRollbackAwareStripeWebhookTestHarness({
      paymentGateway,
      setupOperations: new LookupFailingSetupOperationRepository(),
    });

    await expect(
      processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('setup operation lookup failed');
  });

  it('detaches and records a terminal outcome when signed ownership no longer matches', async () => {
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_wrong_owner',
      userId: crypto.randomUUID(),
      externalCustomerId: 'cus_signed',
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_wrong_owner',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: completion,
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    await seedTrialOwnership(harness, completion, {
      stripeCustomerId: 'cus_other',
    });
    await seedPendingTrialSetupOperation(harness.setupOperations, completion);

    await expect(
      processStripeWebhook(harness.deps, {
        rawBody: 'raw',
        signature: 'sig',
      }),
    ).resolves.toBeUndefined();
    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([
      {
        sessionId: 'cs_setup_wrong_owner',
        externalPaymentMethodId: 'pm_123',
        externalCustomerId: 'cus_signed',
        externalSubscriptionId: completion.externalSubscriptionId,
      },
    ]);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_wrong_owner'),
    ).resolves.toMatchObject({
      status: 'terminal',
      terminalReason: 'billing_ownership_mismatch',
      terminalAt: expect.any(Date),
    });
  });

  // BUG-364 (DEBT-414 F22): a setup Session opened before a portal
  // cancellation can complete after it. The renewal it consented to will not
  // happen, so no card stays on the trial and no consent or acknowledgment is
  // recorded; undoing the cancellation brings back the add-card offer.
  it('detaches the card and records no renewal consent once the trial has a scheduled cancellation', async () => {
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_after_cancellation',
      userId: crypto.randomUUID(),
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_after_cancellation',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: completion,
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    await seedTrialOwnership(harness, completion, { cancelAtPeriodEnd: true });
    await seedPendingTrialSetupOperation(harness.setupOperations, completion);

    await expect(
      processStripeWebhook(harness.deps, {
        rawBody: 'raw',
        signature: 'sig',
      }),
    ).resolves.toBeUndefined();
    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toEqual([]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([
      {
        sessionId: 'cs_setup_after_cancellation',
        externalPaymentMethodId: completion.stripePaymentMethodId,
        externalCustomerId: completion.externalCustomerId,
        externalSubscriptionId: completion.externalSubscriptionId,
      },
    ]);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_after_cancellation'),
    ).resolves.toMatchObject({
      status: 'terminal',
      terminalReason: 'trial_cancellation_scheduled',
      terminalAt: expect.any(Date),
      subscriptionDefaultSetAt: null,
    });
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    expect(harness.renewalNoticeDeliveries.snapshot()).toEqual([]);
  });

  // BUG-364: the cancellation can also be recorded while completion is
  // calling Stripe, after its first check. The consent transaction rechecks,
  // so the card it already set as the default is detached instead.
  it('rechecks the cancellation before recording consent, and detaches a card it already set as the default', async () => {
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_cancelled_midway',
      userId: crypto.randomUUID(),
    });
    let cancelInPortal = async () => undefined;
    class CancellingDuringDefaultGateway extends FakePaymentGateway {
      override async setTrialSubscriptionDefaultPaymentMethod(
        input: Parameters<
          FakePaymentGateway['setTrialSubscriptionDefaultPaymentMethod']
        >[0],
      ): Promise<void> {
        await super.setTrialSubscriptionDefaultPaymentMethod(input);
        await cancelInPortal();
      }
    }
    const paymentGateway = new CancellingDuringDefaultGateway({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: {
        eventId: 'evt_setup_cancelled_midway',
        type: 'checkout.session.completed',
        trialPaymentMethodSetupCompletion: completion,
      },
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    await seedTrialOwnership(harness, completion);
    await seedPendingTrialSetupOperation(harness.setupOperations, completion);
    cancelInPortal = async () => {
      await harness.subscriptions.upsert({
        userId: completion.userId,
        externalSubscriptionId: completion.externalSubscriptionId,
        plan: completion.plan,
        status: 'inTrial',
        currentPeriodEnd: completion.trialEndsAt,
        cancelAtPeriodEnd: true,
        startedAt: new Date('2026-01-22T00:00:00.000Z'),
        billingCycleAnchor: new Date('2026-02-01T00:00:00.000Z'),
        expectedVersion:
          await harness.subscriptions.findObservationVersionByUserId(
            completion.userId,
          ),
      });
    };

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(paymentGateway.trialSubscriptionDefaultInputs).toHaveLength(1);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([
      {
        sessionId: 'cs_setup_cancelled_midway',
        externalPaymentMethodId: completion.stripePaymentMethodId,
        externalCustomerId: completion.externalCustomerId,
        externalSubscriptionId: completion.externalSubscriptionId,
      },
    ]);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_cancelled_midway'),
    ).resolves.toMatchObject({
      status: 'terminal',
      terminalReason: 'trial_cancellation_scheduled',
    });
    await expect(
      harness.setupOperations.hasSubscriptionDefaultSet({
        userId: completion.userId,
        stripeSubscriptionId: completion.externalSubscriptionId,
      }),
    ).resolves.toBe(false);
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    expect(harness.renewalNoticeDeliveries.snapshot()).toEqual([]);
  });

  it('attaches no card and records no consent for a trial canceled outright', async () => {
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_trial_canceled',
      userId: crypto.randomUUID(),
    });
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_setup_trial_canceled',
      type: 'checkout.session.completed',
      trialPaymentMethodSetupCompletion: completion,
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    // An immediate cancellation leaves cancelAtPeriodEnd false.
    await seedTrialOwnership(harness, completion, { status: 'canceled' });
    await seedPendingTrialSetupOperation(harness.setupOperations, completion);

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_trial_canceled'),
    ).resolves.toMatchObject({
      status: 'terminal',
      terminalReason: 'subscription_inactive',
    });
    expect(harness.renewalConsents.snapshot()).toEqual([]);
  });

  describe('when the subscription changes while Stripe is called', () => {
    async function completeWhileSubscriptionChanges(
      sessionId: string,
      change: (completion: TrialSetupCompletion) => {
        externalSubscriptionId: string;
        status: 'inTrial' | 'active' | 'canceled';
        currentPeriodEnd: Date;
      },
    ) {
      const completion = createTestWebhookTrialSetupCompletion({
        sessionId,
        userId: crypto.randomUUID(),
      });
      let changeSubscription = async () => undefined;
      class ChangingDuringDefaultGateway extends FakePaymentGateway {
        override async setTrialSubscriptionDefaultPaymentMethod(
          input: Parameters<
            FakePaymentGateway['setTrialSubscriptionDefaultPaymentMethod']
          >[0],
        ): Promise<void> {
          await super.setTrialSubscriptionDefaultPaymentMethod(input);
          await changeSubscription();
        }
      }
      const paymentGateway = new ChangingDuringDefaultGateway({
        externalCustomerId: 'cus_123',
        checkoutUrl: 'https://stripe/checkout',
        portalUrl: 'https://stripe/portal',
        webhookResult: {
          eventId: `evt_${sessionId}`,
          type: 'checkout.session.completed',
          trialPaymentMethodSetupCompletion: completion,
        },
      });
      const harness = createStripeWebhookTestHarness({ paymentGateway });
      await seedTrialOwnership(harness, completion);
      await seedPendingTrialSetupOperation(harness.setupOperations, completion);
      changeSubscription = async () => {
        await harness.subscriptions.upsert({
          userId: completion.userId,
          plan: completion.plan,
          cancelAtPeriodEnd: false,
          startedAt: new Date('2026-01-22T00:00:00.000Z'),
          billingCycleAnchor: new Date('2026-02-01T00:00:00.000Z'),
          ...change(completion),
          expectedVersion:
            await harness.subscriptions.findObservationVersionByUserId(
              completion.userId,
            ),
        });
      };

      await processStripeWebhook(harness.deps, {
        rawBody: 'raw',
        signature: 'sig',
      });
      return { completion, harness, paymentGateway };
    }

    it('records consent to the accepted end when the trial converts meanwhile', async () => {
      const paidPeriodEnd = new Date('2026-09-13T12:00:00.000Z');
      const { completion, harness } = await completeWhileSubscriptionChanges(
        'cs_setup_period_moved',
        (current) => ({
          externalSubscriptionId: current.externalSubscriptionId,
          status: 'active',
          currentPeriodEnd: paidPeriodEnd,
        }),
      );

      expect(harness.renewalConsents.snapshot()).toEqual([
        expect.objectContaining({
          setupSessionId: 'cs_setup_period_moved',
          trialEndsAt: completion.trialEndsAt,
          cancellationDeadline: completion.trialEndsAt,
        }),
      ]);
    });

    it('records no consent and detaches the card when the trial end moves meanwhile', async () => {
      const { harness, paymentGateway } =
        await completeWhileSubscriptionChanges(
          'cs_setup_trial_moved',
          (current) => ({
            externalSubscriptionId: current.externalSubscriptionId,
            status: 'inTrial',
            currentPeriodEnd: new Date('2026-08-20T12:00:00.000Z'),
          }),
        );

      expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
      await expect(
        harness.setupOperations.findBySessionId('cs_setup_trial_moved'),
      ).resolves.toMatchObject({
        status: 'terminal',
        terminalReason: 'trial_end_changed',
      });
      expect(harness.renewalConsents.snapshot()).toEqual([]);
    });

    it('records no consent and detaches the card when the subscription is no longer the one the Session added it to', async () => {
      const { completion, harness, paymentGateway } =
        await completeWhileSubscriptionChanges(
          'cs_setup_subscription_replaced',
          (current) => ({
            externalSubscriptionId: 'sub_replacement',
            status: 'inTrial',
            currentPeriodEnd: current.trialEndsAt,
          }),
        );

      expect(paymentGateway.trialPaymentMethodDetachInputs).toEqual([
        {
          sessionId: 'cs_setup_subscription_replaced',
          externalPaymentMethodId: completion.stripePaymentMethodId,
          externalCustomerId: completion.externalCustomerId,
          externalSubscriptionId: completion.externalSubscriptionId,
        },
      ]);
      await expect(
        harness.setupOperations.findBySessionId(
          'cs_setup_subscription_replaced',
        ),
      ).resolves.toMatchObject({
        status: 'terminal',
        terminalReason: 'billing_ownership_mismatch',
      });
      expect(harness.renewalConsents.snapshot()).toEqual([]);
      expect(harness.renewalNoticeDeliveries.snapshot()).toEqual([]);
    });

    it('records no consent and detaches the card when the trial is canceled outright', async () => {
      const { harness, paymentGateway } =
        await completeWhileSubscriptionChanges(
          'cs_setup_canceled_midway',
          (current) => ({
            externalSubscriptionId: current.externalSubscriptionId,
            status: 'canceled',
            currentPeriodEnd: current.trialEndsAt,
          }),
        );

      expect(paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
      await expect(
        harness.setupOperations.findBySessionId('cs_setup_canceled_midway'),
      ).resolves.toMatchObject({
        status: 'terminal',
        terminalReason: 'subscription_inactive',
      });
      expect(harness.renewalConsents.snapshot()).toEqual([]);
      expect(harness.renewalNoticeDeliveries.snapshot()).toEqual([]);
    });
  });

  it('allows only one of two concurrent deliveries for the same Session to perform provider writes', async () => {
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_concurrent',
      userId: crypto.randomUUID(),
    });
    let releaseAttach: () => void = () => undefined;
    const attachBarrier = new Promise<void>((resolve) => {
      releaseAttach = resolve;
    });
    let signalAttachStarted: () => void = () => undefined;
    const attachStarted = new Promise<void>((resolve) => {
      signalAttachStarted = resolve;
    });
    // Two deliveries of the same Session arrive as distinct Stripe events;
    // the first holds its attach open until the second has been refused.
    class ConcurrentGateway extends FakePaymentGateway {
      private delivery = 0;

      override async processWebhookEvent(): Promise<WebhookEventResult> {
        this.delivery += 1;
        return {
          eventId: `evt_setup_${this.delivery}`,
          type: 'checkout.session.completed',
          trialPaymentMethodSetupCompletion: { ...completion },
        };
      }

      override async attachTrialPaymentMethod(
        input: Parameters<FakePaymentGateway['attachTrialPaymentMethod']>[0],
      ): Promise<void> {
        await super.attachTrialPaymentMethod(input);
        signalAttachStarted();
        await attachBarrier;
      }
    }
    const paymentGateway = new ConcurrentGateway({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: { eventId: 'unused', type: 'charge.refunded' },
      trialCardSubscription: {
        plan: completion.plan,
        trialEndsAt: completion.trialEndsAt,
      },
    });
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    await seedTrialOwnership(harness, completion);
    await seedPendingTrialSetupOperation(harness.setupOperations, completion);

    const first = processStripeWebhook(harness.deps, {
      rawBody: 'raw-1',
      signature: 'sig-1',
    });
    await attachStarted;
    const second = processStripeWebhook(harness.deps, {
      rawBody: 'raw-2',
      signature: 'sig-2',
    });
    await expect(second).rejects.toMatchObject({ code: 'CONFLICT' });
    releaseAttach();
    await expect(first).resolves.toBeUndefined();

    expect(paymentGateway.trialPaymentMethodAttachInputs).toHaveLength(1);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toHaveLength(1);
  });

  it('resumes after the lease without repeating an already-recorded attach', async () => {
    const completion = createTestWebhookTrialSetupCompletion({
      sessionId: 'cs_setup_recovery',
      userId: crypto.randomUUID(),
    });
    let defaultAttempts = 0;
    class OnceFailingDefaultGateway extends FakePaymentGateway {
      override async setTrialSubscriptionDefaultPaymentMethod(
        input: Parameters<
          FakePaymentGateway['setTrialSubscriptionDefaultPaymentMethod']
        >[0],
      ): Promise<void> {
        defaultAttempts += 1;
        if (defaultAttempts === 1) throw new Error('transient');
        await super.setTrialSubscriptionDefaultPaymentMethod(input);
      }
    }
    const paymentGateway = new OnceFailingDefaultGateway({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: {
        eventId: 'evt_setup_recovery',
        type: 'checkout.session.completed',
        trialPaymentMethodSetupCompletion: completion,
      },
    });
    let now = new Date('2026-08-06T12:00:00Z');
    const harness = createStripeWebhookTestHarness({
      paymentGateway,
      now: () => now,
    });
    await seedTrialOwnership(harness, completion);
    await seedPendingTrialSetupOperation(harness.setupOperations, completion);

    await expect(
      processStripeWebhook(harness.deps, {
        rawBody: 'raw',
        signature: 'sig',
      }),
    ).rejects.toThrow('transient');
    now = new Date('2026-08-06T12:06:00Z');
    await expect(
      processStripeWebhook(harness.deps, {
        rawBody: 'raw',
        signature: 'sig',
      }),
    ).resolves.toBeUndefined();

    expect(paymentGateway.trialPaymentMethodAttachInputs).toHaveLength(1);
    expect(defaultAttempts).toBe(2);
    expect(paymentGateway.trialSubscriptionDefaultInputs).toHaveLength(1);
    await expect(
      harness.setupOperations.findBySessionId('cs_setup_recovery'),
    ).resolves.toMatchObject({ status: 'completed' });
  });
});
