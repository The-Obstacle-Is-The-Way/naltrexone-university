import { describe, expect, it } from 'vitest';
import type { WebhookEventResult } from '@/src/application/ports/gateways';
import { FakePaymentGateway } from '@/src/application/test-helpers/fakes';
import {
  createTestWebhookInitialSubscriptionConsent,
  createTestWebhookSubscriptionUpdate,
} from '@/src/application/test-helpers/webhook-event-results';
import { processStripeWebhook } from './stripe-webhook-controller';
import { createStripeWebhookTestHarness } from './test-helpers/stripe-webhook-controller-harness';

const trialEndsAt = new Date('2027-01-02T21:15:00.000Z');
const signedPayload = { rawBody: 'raw', signature: 'sig' };

// The controller reads the event once to find its user, then again beside
// each write. Each read is served from the list, the last one repeating.
class SequencedPaymentGateway extends FakePaymentGateway {
  private readonly reads: WebhookEventResult[];

  constructor(first: WebhookEventResult, ...later: WebhookEventResult[]) {
    super({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: first,
    });
    this.reads = [first, ...later];
  }

  override async processWebhookEvent(
    rawBody: string,
    signature: string,
  ): Promise<WebhookEventResult> {
    const fallback = await super.processWebhookEvent(rawBody, signature);
    const index = Math.min(this.webhookInputs.length, this.reads.length) - 1;
    return this.reads[index] ?? fallback;
  }
}

function completion(
  userId: string,
  evidence: Pick<
    WebhookEventResult,
    'initialSubscriptionConsent' | 'unusableTrialConsent'
  >,
): WebhookEventResult {
  return {
    eventId: 'evt_dated_trial',
    type: 'checkout.session.completed',
    subscriptionUpdate: createTestWebhookSubscriptionUpdate({
      userId,
      status: 'inTrial',
      currentPeriodEnd: trialEndsAt,
    }),
    ...evidence,
  };
}

function verified(userId: string): WebhookEventResult {
  return completion(userId, {
    initialSubscriptionConsent: createTestWebhookInitialSubscriptionConsent({
      userId,
      checkoutSessionId: 'cs_dated_trial',
      trialEndsAt,
    }),
  });
}

describe('processStripeWebhook for a trial sold with an exact end', () => {
  it('records the accepted end as the trial end and the cancellation deadline, even once a paid period has begun', async () => {
    const userId = crypto.randomUUID();
    const late = verified(userId);
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway({
        ...late,
        subscriptionUpdate: createTestWebhookSubscriptionUpdate({
          userId,
          status: 'active',
          currentPeriodEnd: new Date('2027-02-02T21:15:00.000Z'),
        }),
      }),
    });

    await processStripeWebhook(harness.deps, signedPayload);

    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        checkoutSessionId: 'cs_dated_trial',
        trialEndsAt,
        cancellationDeadline: trialEndsAt,
      }),
    ]);
  });

  it('records only evidence that matches the subscription it stores beside it', async () => {
    const userId = crypto.randomUUID();
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(
        verified(userId),
        completion(userId, { unusableTrialConsent: true }),
      ),
    });

    await processStripeWebhook(harness.deps, signedPayload);

    expect(harness.renewalConsents.snapshot()).toEqual([]);
    await expect(
      harness.subscriptions.findByUserId(userId),
    ).resolves.toMatchObject({ status: 'inTrial' });
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('records evidence that is only usable by the time the subscription is stored', async () => {
    const userId = crypto.randomUUID();
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(
        completion(userId, { unusableTrialConsent: true }),
        verified(userId),
      ),
    });

    await processStripeWebhook(harness.deps, signedPayload);

    expect(harness.renewalConsents.snapshot()).toHaveLength(1);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([]);
  });

  // The first delivery can stop after its commit and before its alert. The
  // alerts' own cooldown keeps an ordinary repeat quiet.
  it('raises the alert again when Stripe delivers the event again', async () => {
    const userId = crypto.randomUUID();
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(
        completion(userId, { unusableTrialConsent: true }),
      ),
    });

    await processStripeWebhook(harness.deps, signedPayload);
    await processStripeWebhook(harness.deps, signedPayload);

    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('raises no alert again for a subscription that is no longer stored', async () => {
    const userId = crypto.randomUUID();
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(
        completion(userId, { unusableTrialConsent: true }),
      ),
    });
    await processStripeWebhook(harness.deps, signedPayload);
    await harness.subscriptions.upsert({
      ...createTestWebhookSubscriptionUpdate({ userId, status: 'active' }),
      externalSubscriptionId: 'sub_later',
      currentPeriodEnd: new Date('2028-01-02T21:15:00.000Z'),
      expectedVersion:
        await harness.subscriptions.findObservationVersionByUserId(userId),
    });

    await processStripeWebhook(harness.deps, signedPayload);

    expect(harness.acknowledgment.operationalAlerts.raised).toHaveLength(1);
  });
});
