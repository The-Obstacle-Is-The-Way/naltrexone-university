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

const unusable = {
  kind: 'unusable',
  datedTrial: true,
  reason: 'consent_trial_end_mismatch',
} as const;

function completion(
  userId: string,
  consent: NonNullable<
    WebhookEventResult['completedSubscriptionCheckout']
  >['consent'],
): WebhookEventResult {
  return {
    eventId: 'evt_dated_trial',
    type: 'checkout.session.completed',
    subscriptionUpdate: createTestWebhookSubscriptionUpdate({
      userId,
      status: 'inTrial',
      currentPeriodEnd: trialEndsAt,
    }),
    completedSubscriptionCheckout: {
      sessionId: 'cs_dated_trial',
      externalCustomerId: 'cus_123',
      consent,
    },
  };
}

function verified(userId: string): WebhookEventResult {
  return completion(userId, {
    kind: 'verified',
    evidence: createTestWebhookInitialSubscriptionConsent({
      userId,
      checkoutSessionId: 'cs_dated_trial',
      trialEndsAt,
      cancellationDeadline: trialEndsAt,
    }),
  });
}

describe('processStripeWebhook for a trial sold with an exact end', () => {
  it('rejects a subscription completion that drops the evidence decision on refresh', async () => {
    const userId = crypto.randomUUID();
    const missing = verified(userId);
    delete missing.completedSubscriptionCheckout;
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(verified(userId), missing),
    });
    await expect(
      processStripeWebhook(harness.deps, signedPayload),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    await expect(
      harness.subscriptions.findByUserId(userId),
    ).resolves.toBeNull();
  });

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
        completion(userId, unusable),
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
        completion(userId, unusable),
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
      paymentGateway: new SequencedPaymentGateway(completion(userId, unusable)),
    });

    await processStripeWebhook(harness.deps, signedPayload);
    await processStripeWebhook(harness.deps, signedPayload);

    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('uses the refreshed reading when recovering a processed completion exactly once', async () => {
    const userId = crypto.randomUUID();
    const missing = completion(userId, unusable);
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(
        missing,
        missing,
        missing,
        verified(userId),
      ),
    });
    await processStripeWebhook(harness.deps, signedPayload);
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    const version =
      await harness.subscriptions.findObservationVersionByUserId(userId);
    await processStripeWebhook(harness.deps, signedPayload);
    await processStripeWebhook(harness.deps, signedPayload);
    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        userId,
        trialEndsAt,
        cancellationDeadline: trialEndsAt,
      }),
    ]);
    expect(harness.renewalNoticeDeliveries.records).toHaveLength(1);
    expect(
      await harness.subscriptions.findObservationVersionByUserId(userId),
    ).toBe(version);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('never recovers from an earlier reading when the fresh trial evidence fails', async () => {
    const userId = crypto.randomUUID();
    const missing = completion(userId, unusable);
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(
        missing,
        missing,
        verified(userId),
        missing,
      ),
    });
    await processStripeWebhook(harness.deps, signedPayload);
    await processStripeWebhook(harness.deps, signedPayload);
    expect(harness.renewalConsents.snapshot()).toEqual([]);
    expect(harness.renewalNoticeDeliveries.records).toHaveLength(0);
    expect(harness.acknowledgment.operationalAlerts.raised).toEqual(
      Array(2).fill({ kind: 'trial_consent_unusable', count: 1 }),
    );
  });

  it('reports a missing agreement without repeating the conversion alert for a replaced trial', async () => {
    const userId = crypto.randomUUID();
    const harness = createStripeWebhookTestHarness({
      paymentGateway: new SequencedPaymentGateway(completion(userId, unusable)),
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

    expect(harness.acknowledgment.operationalAlerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
      { kind: 'checkout_consent_unusable', count: 1 },
    ]);
  });
});
