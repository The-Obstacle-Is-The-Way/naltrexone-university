import { beforeEach, describe, expect, it } from 'vitest';
import type { MarkTrialPaymentMethodSetupTerminalInput } from '@/src/application/ports/trial-payment-method-setup-operation-repository';
import {
  FakePaymentGateway,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import { createTestWebhookTrialSetupCompletion } from '@/src/application/test-helpers/webhook-event-results';
import { processStripeWebhook } from './stripe-webhook-controller';
import {
  createRollbackAwareStripeWebhookTestHarness,
  seedPendingTrialSetupOperation,
  seedTrialOwnership,
} from './test-helpers/stripe-webhook-controller-harness';

const sessionId = 'cs_setup_refused';
const eventId = 'evt_setup_refused';

// The harness rebuilds the repository for each transaction, so what fails
// next is kept outside it.
let refusalWriteFails = false;

class RefusalWriteFailingOperations extends FakeTrialPaymentMethodSetupOperationRepository {
  override async markTerminal(
    input: MarkTrialPaymentMethodSetupTerminalInput,
  ): Promise<void> {
    if (refusalWriteFails) throw new Error('refusal write failed');
    await super.markTerminal(input);
  }
}

// Refusing a card takes two steps: say so, then remove it. A delivery can stop
// between them, and the trial can change before the next one.
describe('processStripeWebhook trial card refusals across deliveries', () => {
  const accepted = createTestWebhookTrialSetupCompletion({
    sessionId,
    userId: crypto.randomUUID(),
  });
  let cardRemovalFails: boolean;
  let now: Date;

  class RemovalFailingGateway extends FakePaymentGateway {
    override async detachTrialPaymentMethod(
      input: Parameters<FakePaymentGateway['detachTrialPaymentMethod']>[0],
    ): Promise<void> {
      if (cardRemovalFails) throw new Error('card removal failed');
      await super.detachTrialPaymentMethod(input);
    }
  }

  beforeEach(() => {
    refusalWriteFails = false;
    cardRemovalFails = false;
    now = new Date('2026-08-07T12:00:00Z');
  });

  async function openCompletedSetup() {
    const paymentGateway = new RemovalFailingGateway({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: {
        eventId,
        type: 'checkout.session.completed',
        trialPaymentMethodSetupCompletion: accepted,
      },
    });
    const harness = createRollbackAwareStripeWebhookTestHarness({
      paymentGateway,
      setupOperations: new RefusalWriteFailingOperations(),
      now: () => now,
    });
    await seedPendingTrialSetupOperation(harness.setupOperations, accepted);
    const scheduleCancellation = async (cancelAtPeriodEnd: boolean) => {
      const version =
        await harness.subscriptions.findObservationVersionByUserId(
          accepted.userId,
        );
      await seedTrialOwnership(harness, accepted, {
        cancelAtPeriodEnd,
        expectedVersion: version,
      });
    };
    await scheduleCancellation(true);
    return {
      harness,
      paymentGateway,
      undoCancellation: () => scheduleCancellation(false),
      deliver: () =>
        processStripeWebhook(harness.deps, {
          rawBody: 'raw',
          signature: 'sig',
        }),
      deliverAfterTheLease: async () => {
        now = new Date('2026-08-07T13:00:00Z');
        await processStripeWebhook(harness.deps, {
          rawBody: 'raw',
          signature: 'sig',
        });
      },
    };
  }

  it('keeps a refusal whose card could not be removed, and finishes it on the next delivery', async () => {
    const setup = await openCompletedSetup();
    cardRemovalFails = true;
    await expect(setup.deliver()).rejects.toThrow('card removal failed');
    await expect(
      setup.harness.setupOperations.findBySessionId(sessionId),
    ).resolves.toMatchObject({
      status: 'terminal',
      terminalReason: 'trial_cancellation_scheduled',
    });
    await expect(
      setup.harness.stripeEvents.peek(eventId),
    ).resolves.toMatchObject({ processedAt: null });

    // The learner undoes the cancellation, but the card is already refused.
    await setup.undoCancellation();
    cardRemovalFails = false;
    await setup.deliverAfterTheLease();

    expect(setup.paymentGateway.trialPaymentMethodAttachInputs).toEqual([]);
    expect(setup.paymentGateway.trialPaymentMethodDetachInputs).toHaveLength(1);
    expect(setup.harness.renewalConsents.snapshot()).toEqual([]);
    await expect(
      setup.harness.setupOperations.findBySessionId(sessionId),
    ).resolves.toMatchObject({ status: 'terminal' });
    await expect(
      setup.harness.stripeEvents.peek(eventId),
    ).resolves.toMatchObject({ processedAt: expect.any(Date), error: null });
  });

  it('removes no card until its refusal is on record, so a later delivery can still save it', async () => {
    const setup = await openCompletedSetup();
    refusalWriteFails = true;
    await expect(setup.deliver()).rejects.toThrow('refusal write failed');
    expect(setup.paymentGateway.trialPaymentMethodDetachInputs).toEqual([]);

    await setup.undoCancellation();
    refusalWriteFails = false;
    await setup.deliverAfterTheLease();

    expect(setup.paymentGateway.trialPaymentMethodDetachInputs).toEqual([]);
    expect(setup.paymentGateway.trialSubscriptionDefaultInputs).toHaveLength(1);
    await expect(
      setup.harness.setupOperations.findBySessionId(sessionId),
    ).resolves.toMatchObject({ status: 'completed' });
    expect(setup.harness.renewalConsents.snapshot()).toHaveLength(1);
  });
});
