import { describe, expect, it } from 'vitest';
import type { WebhookEventResult } from '@/src/application/ports';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakePaymentGateway,
  FakeRenewalConsentRecordRepository,
  FakeRenewalNoticeDeliveryRepository,
  FakeSha256Hasher,
  FakeStripeCustomerRepository,
  FakeStripeEventRepository,
  FakeSubscriptionRepository,
  FakeTransactionalEmailGateway,
  FakeTrialPaymentMethodSetupOperationRepository,
  FakeUserRepository,
} from '@/src/application/test-helpers/fakes';
import { createTestWebhookSubscriptionUpdate } from '@/src/application/test-helpers/webhook-event-results';
import { DispatchRenewalNoticeDeliveryUseCase } from '@/src/application/use-cases';
import type { NewRenewalNoticeDelivery } from '@/src/domain/entities';
import {
  processStripeWebhook,
  type StripeWebhookDeps,
  type StripeWebhookTransaction,
} from './stripe-webhook-controller';

const now = new Date('2026-08-07T12:00:00.000Z');

class ObservingDeliveryRepository extends FakeRenewalNoticeDeliveryRepository {
  savedDuringTransaction: boolean | null = null;

  constructor(
    hasher: FakeSha256Hasher,
    private readonly isTransactionActive: () => boolean,
  ) {
    super(() => now, hasher);
  }

  override async saveQueued(input: NewRenewalNoticeDelivery) {
    this.savedDuringTransaction = this.isTransactionActive();
    return super.saveQueued(input);
  }
}

function checkoutEvent(userId: string): WebhookEventResult {
  return {
    eventId: 'evt_checkout_ack',
    occurredAt: new Date('2026-08-07T11:55:00.000Z'),
    type: 'checkout.session.completed',
    subscriptionUpdate: createTestWebhookSubscriptionUpdate({
      userId,
      currentPeriodEnd: new Date('2026-09-07T12:00:00.000Z'),
    }),
    completedSubscriptionCheckout: {
      sessionId: 'cs_123',
      externalCustomerId: 'cus_123',
      consent: {
        kind: 'verified',
        evidence: {
          trialEndsAt: null,
          cancellationDeadline: new Date('2026-09-07T12:00:00.000Z'),
          checkoutSessionId: 'cs_123',
          userId,
          externalCustomerId: 'cus_123',
          externalSubscriptionId: 'sub_123',
          plan: 'monthly' as const,
          amountCents: 2900,
          currency: 'usd' as const,
          frequency: 'month' as const,
          disclosureSnapshot: 'Renews monthly at $29 until canceled.',
          disclosureVersion: '2026-08-05',
          termsVersion: '2026-08-05',
          termsHash: 'terms-hash',
          cancellationMethod:
            'Cancel on the Billing page in the app or email support@addictionboards.com.',
          acceptedAt: new Date('2026-08-07T11:55:00.000Z'),
        },
      },
    },
  };
}

function createHarness(input?: {
  configured?: boolean;
  clearConsentUserReference?: boolean;
  dispatchError?: Error;
  findUserById?: StripeWebhookTransaction['users']['findById'];
  userId?: string;
  webhookResult?: WebhookEventResult;
  paymentGateway?: (webhookResult: WebhookEventResult) => FakePaymentGateway;
  providerResult?:
    | { status: 'accepted'; providerEventId: string }
    | { status: 'transient_failure'; failureCode: string };
}) {
  const userId = input?.userId ?? crypto.randomUUID();
  const stripeEvents = new FakeStripeEventRepository();
  const subscriptions = new FakeSubscriptionRepository();
  const stripeCustomers = new FakeStripeCustomerRepository();
  const setupOperations = new FakeTrialPaymentMethodSetupOperationRepository();
  const renewalConsents = new FakeRenewalConsentRecordRepository();
  const hasher = new FakeSha256Hasher();
  let transactionActive = false;
  const renewalDeliveries = new ObservingDeliveryRepository(
    hasher,
    () => transactionActive,
  );
  let providerObservedTransactionActive: boolean | null = null;
  const emailGatewayInput = {
    configured: input?.configured ?? true,
    onSend: () => {
      providerObservedTransactionActive = transactionActive;
    },
    ...(input?.providerResult ? { results: [input.providerResult] } : {}),
  };
  const emailGateway = new FakeTransactionalEmailGateway(emailGatewayInput);
  const webhookResult = input?.webhookResult ?? checkoutEvent(userId);
  const paymentGateway =
    input?.paymentGateway?.(webhookResult) ??
    new FakePaymentGateway({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult,
    });
  const providerDispatch = new DispatchRenewalNoticeDeliveryUseCase(
    renewalDeliveries,
    emailGateway,
    // Acknowledgments are never revalidated against these.
    {
      subscriptions: new FakeSubscriptionRepository(),
      users: new FakeUserRepository(),
    },
    hasher,
    new FakeLogger(),
    new FakeOperationalAlerts(),
    () => now,
    () => 'attempt-1',
  );
  const dispatch = {
    execute: async (dispatchInput: { deliveryId: string }) => {
      if (input?.dispatchError) throw input.dispatchError;
      return providerDispatch.execute(dispatchInput);
    },
  };
  const logger = new FakeLogger();
  const deps: StripeWebhookDeps = {
    paymentGateway,
    operationalAlerts: new FakeOperationalAlerts(),
    subscriptionVersions: subscriptions,
    logger,
    now: () => now,
    appUrl: 'https://addictionboards.com',
    sha256Hasher: hasher,
    dispatchRenewalNoticeDelivery: dispatch,
    transaction: async (fn) => {
      transactionActive = true;
      try {
        return await fn({
          stripeEvents,
          subscriptions,
          stripeCustomers,
          trialPaymentMethodSetupOperations: setupOperations,
          renewalConsentRecords: {
            ...renewalConsents,
            save: async (...args: Parameters<typeof renewalConsents.save>) => {
              const saved = await renewalConsents.save(...args);
              if (!input?.clearConsentUserReference) return saved;
              const savedUserId = saved.userId;
              if (savedUserId) renewalConsents.clearUserReference(savedUserId);
              const userless = await renewalConsents.findById(saved.id);
              if (!userless) throw new Error('expected saved consent');
              return userless;
            },
            findById: renewalConsents.findById.bind(renewalConsents),
            findBySource: renewalConsents.findBySource.bind(renewalConsents),
            hasTrialCheckoutConsent:
              renewalConsents.hasTrialCheckoutConsent.bind(renewalConsents),
            markSubscriptionTerminated:
              renewalConsents.markSubscriptionTerminated.bind(renewalConsents),
            pruneExpired: renewalConsents.pruneExpired.bind(renewalConsents),
          },
          renewalNoticeDeliveries: renewalDeliveries,
          users: {
            acquireSubscriptionWriteLock: new FakeUserRepository()
              .acquireSubscriptionWriteLock,
            findById:
              input?.findUserById ??
              (async (id: string) => ({
                id,
                email: 'subscriber@example.com',
                createdAt: now,
                updatedAt: now,
              })),
          },
        });
      } finally {
        transactionActive = false;
      }
    },
  };

  return {
    deps,
    emailGateway,
    logger,
    paymentGateway,
    providerObservedTransactionActive: () => providerObservedTransactionActive,
    renewalConsents,
    renewalDeliveries,
    setupOperations,
    stripeCustomers,
    subscriptions,
    userId,
  };
}

// BUG-343 option 3: the completion sweep runs before the acknowledgment is
// sent, so a slow send does not hold the customer's other Sessions open, and
// a failed sweep still lets the acknowledgment go before the delivery fails.
class SweepObservingPaymentGateway extends FakePaymentGateway {
  sentBeforeSweep: number | null = null;

  constructor(
    webhookResult: WebhookEventResult,
    private readonly sentSoFar: () => number,
    otherCheckoutSessionsError?: Error,
  ) {
    super({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult,
      ...(otherCheckoutSessionsError ? { otherCheckoutSessionsError } : {}),
    });
  }

  override async expireOtherOpenCheckoutSessions(
    input: Parameters<FakePaymentGateway['expireOtherOpenCheckoutSessions']>[0],
  ): Promise<void> {
    this.sentBeforeSweep = this.sentSoFar();
    return super.expireOtherOpenCheckoutSessions(input);
  }
}

describe('Stripe webhook renewal acknowledgment and the completion sweep', () => {
  it("sweeps the customer's other Sessions before sending the acknowledgment", async () => {
    const observed: { gateway?: SweepObservingPaymentGateway } = {};
    const userId = crypto.randomUUID();
    const harness = createHarness({
      userId,
      webhookResult: checkoutEvent(userId),
      paymentGateway: (webhookResult) => {
        observed.gateway = new SweepObservingPaymentGateway(
          webhookResult,
          () => harness.emailGateway.sendInputs.length,
        );
        return observed.gateway;
      },
    });

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(observed.gateway?.sentBeforeSweep).toBe(0);
    expect(harness.emailGateway.sendInputs).toHaveLength(1);
  });

  it('still sends the acknowledgment when the sweep fails, then fails the delivery', async () => {
    const userId = crypto.randomUUID();
    const harness = createHarness({
      userId,
      webhookResult: checkoutEvent(userId),
      paymentGateway: (webhookResult) =>
        new SweepObservingPaymentGateway(
          webhookResult,
          () => harness.emailGateway.sendInputs.length,
          new Error('expire failed'),
        ),
    });

    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('expire failed');

    expect(harness.emailGateway.sendInputs).toHaveLength(1);
  });
});

// BUG-385: the card-only invoice step runs after the acknowledgment is sent,
// so a slow Stripe does not hold it, and a failed step, or a failed sweep,
// still lets it go before the delivery fails.
class InvoiceStepObservingPaymentGateway extends FakePaymentGateway {
  sentBeforeInvoiceStep: number | null = null;

  constructor(
    webhookResult: WebhookEventResult,
    private readonly sentSoFar: () => number,
    errors: {
      otherCheckoutSessionsError?: Error;
      cardOnlyInvoicesError?: Error;
    },
  ) {
    super({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult,
      ...errors,
    });
  }

  override async restrictSubscriptionInvoicesToCards(
    input: Parameters<
      FakePaymentGateway['restrictSubscriptionInvoicesToCards']
    >[0],
  ): Promise<void> {
    this.sentBeforeInvoiceStep = this.sentSoFar();
    return super.restrictSubscriptionInvoicesToCards(input);
  }
}

describe('Stripe webhook renewal acknowledgment and the card-only invoice step', () => {
  function harnessWith(errors: {
    otherCheckoutSessionsError?: Error;
    cardOnlyInvoicesError?: Error;
  }) {
    const observed: { gateway?: InvoiceStepObservingPaymentGateway } = {};
    const userId = crypto.randomUUID();
    const harness = createHarness({
      userId,
      webhookResult: checkoutEvent(userId),
      paymentGateway: (webhookResult) => {
        observed.gateway = new InvoiceStepObservingPaymentGateway(
          webhookResult,
          () => harness.emailGateway.sendInputs.length,
          errors,
        );
        return observed.gateway;
      },
    });
    return { harness, observed };
  }

  it('sends the acknowledgment before setting card-only invoice payment methods', async () => {
    const { harness, observed } = harnessWith({});

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(observed.gateway?.sentBeforeInvoiceStep).toBe(1);
  });

  it('still sends the acknowledgment when the card-only invoice step fails, then fails the delivery', async () => {
    const { harness } = harnessWith({
      cardOnlyInvoicesError: new Error('update failed'),
    });

    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('update failed');

    expect(harness.emailGateway.sendInputs).toHaveLength(1);
  });

  it("runs the card-only invoice step when the sweep fails, fails the delivery with the sweep's error and logs the step's", async () => {
    const { harness, observed } = harnessWith({
      otherCheckoutSessionsError: new Error('expire failed'),
      cardOnlyInvoicesError: new Error('update failed'),
    });

    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('expire failed');

    expect(observed.gateway?.cardOnlyInvoiceInputs).toHaveLength(1);
    expect(harness.logger.errorCalls.map(({ msg }) => msg)).toContain(
      "Could not set a stored subscription's invoice payment methods to cards; the delivery fails for the completion sweep",
    );
  });

  it("runs the card-only invoice step on a redelivery whose sweep fails again, and fails it with the sweep's error", async () => {
    const { harness, observed } = harnessWith({
      otherCheckoutSessionsError: new Error('expire failed'),
      cardOnlyInvoicesError: new Error('update failed'),
    });
    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('expire failed');

    // Stripe sends it again: the event is already processed, the sweep
    // still fails, and the step still runs.
    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('expire failed');

    expect(observed.gateway?.cardOnlyInvoiceInputs).toHaveLength(2);
    expect(
      harness.logger.errorCalls.filter(
        ({ msg }) =>
          msg ===
          "Could not set a stored subscription's invoice payment methods to cards; the delivery fails for the completion sweep",
      ),
    ).toHaveLength(2);
  });
});

describe('Stripe webhook renewal acknowledgment', () => {
  it.each([
    { checkoutSessionId: 'cs_elsewhere' },
    { userId: crypto.randomUUID() },
    { externalCustomerId: 'cus_elsewhere' },
    { externalSubscriptionId: 'sub_elsewhere' },
    { plan: 'annual' },
  ] as const)(
    'refuses verified evidence for a different agreement (%j)',
    async (mismatch) => {
      const userId = crypto.randomUUID();
      const event = checkoutEvent(userId);
      const consent = event.completedSubscriptionCheckout?.consent;
      if (consent?.kind !== 'verified')
        throw new Error('Expected verified consent');
      consent.evidence = { ...consent.evidence, ...mismatch };
      const harness = createHarness({ userId, webhookResult: event });

      await expect(
        processStripeWebhook(harness.deps, {
          rawBody: 'raw',
          signature: 'sig',
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(harness.renewalConsents.snapshot()).toEqual([]);
      expect(harness.renewalDeliveries.records).toEqual([]);
      expect(harness.emailGateway.sendInputs).toEqual([]);
    },
  );

  it('reports missing paid evidence on commit and replay, then recovers once without reapplying the subscription', async () => {
    const userId = crypto.randomUUID();
    const event = checkoutEvent(userId);
    const alerts = new FakeOperationalAlerts();
    const harness = createHarness({
      userId,
      webhookResult: {
        ...event,
        completedSubscriptionCheckout: {
          sessionId: 'cs_123',
          externalCustomerId: 'cus_123',
          consent: {
            kind: 'unusable',
            datedTrial: false,
            reason: 'consent_disclosure_unverified',
          },
        },
      },
    });
    const input = { rawBody: 'raw', signature: 'sig' };
    const deps = { ...harness.deps, operationalAlerts: alerts };
    await processStripeWebhook(deps, input);
    await processStripeWebhook(deps, input);
    expect(alerts.raised).toEqual(
      Array(2).fill({ kind: 'checkout_consent_unusable', count: 1 }),
    );
    expect(harness.renewalConsents.snapshot()).toHaveLength(0);
    expect(harness.emailGateway.sendInputs).toHaveLength(0);
    const version =
      await harness.subscriptions.findObservationVersionByUserId(userId);
    const recovered = {
      ...deps,
      paymentGateway: new FakePaymentGateway({
        externalCustomerId: 'cus_123',
        checkoutUrl: 'https://stripe/checkout',
        portalUrl: 'https://stripe/portal',
        webhookResult: event,
      }),
    };
    await processStripeWebhook(recovered, input);
    await processStripeWebhook(recovered, input);
    expect(harness.renewalConsents.snapshot()).toHaveLength(1);
    expect(harness.renewalDeliveries.records).toHaveLength(1);
    expect(harness.renewalDeliveries.savedDuringTransaction).toBe(true);
    expect(harness.providerObservedTransactionActive()).toBe(false);
    expect(harness.emailGateway.sendInputs).toHaveLength(1);
    expect(
      await harness.subscriptions.findObservationVersionByUserId(userId),
    ).toBe(version);
    expect(alerts.raised).toHaveLength(2);
  });

  it('commits the consent and acknowledgment together before provider dispatch', async () => {
    const harness = createHarness();

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(harness.renewalConsents.snapshot()).toHaveLength(1);
    expect(harness.renewalDeliveries.records).toEqual([
      expect.objectContaining({
        noticeKind: 'acknowledgment',
        consentRecordId: harness.renewalConsents.snapshot()[0]?.id,
        destination: 'subscriber@example.com',
        status: 'accepted',
      }),
    ]);
    expect(harness.renewalDeliveries.savedDuringTransaction).toBe(true);
    expect(harness.providerObservedTransactionActive()).toBe(false);
    expect(harness.emailGateway.sendInputs).toHaveLength(1);
  });

  it('keeps verified consent and the queued acknowledgment when Resend is unconfigured', async () => {
    const harness = createHarness({ configured: false });

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(harness.renewalConsents.snapshot()).toHaveLength(1);
    expect(harness.renewalDeliveries.records).toEqual([
      expect.objectContaining({ status: 'queued', attemptCount: 0 }),
    ]);
    expect(harness.emailGateway.sendInputs).toEqual([]);
  });

  it('does not roll back consent when the provider returns a transient failure', async () => {
    const harness = createHarness({
      providerResult: {
        status: 'transient_failure',
        failureCode: 'rate_limit_exceeded',
      },
    });

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(harness.renewalConsents.snapshot()).toHaveLength(1);
    expect(harness.renewalDeliveries.records).toEqual([
      expect.objectContaining({
        status: 'transient_failure',
        failureCode: 'rate_limit_exceeded',
      }),
    ]);
  });

  it('fails closed when a persisted initial consent has no local user reference', async () => {
    const harness = createHarness({ clearConsentUserReference: true });

    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Initial renewal consent is missing its local user',
    });
    expect(harness.emailGateway.sendInputs).toEqual([]);
  });

  it('fails closed when the acknowledgment recipient no longer exists', async () => {
    const harness = createHarness({ findUserById: async () => null });

    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Renewal acknowledgment recipient not found',
    });
    expect(harness.emailGateway.sendInputs).toEqual([]);
  });

  it('keeps committed consent and acknowledgment when post-commit dispatch throws', async () => {
    const harness = createHarness({
      dispatchError: new Error('provider unavailable'),
    });

    await expect(
      processStripeWebhook(harness.deps, { rawBody: 'raw', signature: 'sig' }),
    ).resolves.toBeUndefined();
    expect(harness.renewalConsents.snapshot()).toHaveLength(1);
    expect(harness.renewalDeliveries.records).toEqual([
      expect.objectContaining({ status: 'queued' }),
    ]);
    expect(harness.logger.errorCalls).toContainEqual({
      context: {
        eventId: 'evt_checkout_ack',
        error: { name: 'Error' },
      },
      msg: 'Renewal acknowledgment dispatch failed',
    });
  });

  it('queues the setup-mode acknowledgment only after the verified setup completion', async () => {
    const trialEndsAt = new Date('2026-08-14T12:00:00.000Z');
    const userId = crypto.randomUUID();
    const harness = createHarness({
      configured: false,
      userId,
      webhookResult: {
        eventId: 'evt_setup_ack',
        type: 'checkout.session.completed',
        trialPaymentMethodSetupCompletion: {
          sessionId: 'cs_setup_123',
          userId,
          externalCustomerId: 'cus_123',
          externalSubscriptionId: 'sub_123',
          plan: 'monthly',
          amountCents: 2900,
          currency: 'usd',
          frequency: 'month',
          trialEndsAt,
          disclosureVersion: '2026-08-05',
          termsVersion: '2026-08-05',
          termsHash: 'terms-hash',
          stripePaymentMethodId: 'pm_123',
          acceptedAt: now,
        },
      },
    });
    await harness.subscriptions.upsert({
      userId: harness.userId,
      externalSubscriptionId: 'sub_123',
      plan: 'monthly',
      status: 'inTrial',
      currentPeriodEnd: trialEndsAt,
      cancelAtPeriodEnd: false,
      startedAt: new Date('2026-01-22T00:00:00.000Z'),
      billingCycleAnchor: new Date('2026-02-01T00:00:00.000Z'),
      expectedVersion: null,
    });
    await harness.stripeCustomers.insert(harness.userId, 'cus_123');
    await harness.setupOperations.createPending({
      sessionId: 'cs_setup_123',
      userId: harness.userId,
      stripeCustomerId: 'cus_123',
      stripeSubscriptionId: 'sub_123',
      plan: 'monthly',
      amountCents: 2900,
      currency: 'usd',
      frequency: 'month',
      trialEndsAt,
      disclosureSnapshot: 'Renews monthly at $29 until canceled.',
      disclosureVersion: '2026-08-05',
      termsVersion: '2026-08-05',
      termsHash: 'terms-hash',
      cancellationMethod:
        'Cancel on the Billing page in the app or email support@addictionboards.com.',
    });

    await processStripeWebhook(harness.deps, {
      rawBody: 'raw',
      signature: 'sig',
    });

    expect(harness.renewalConsents.snapshot()).toEqual([
      expect.objectContaining({ setupSessionId: 'cs_setup_123' }),
    ]);
    expect(harness.renewalDeliveries.records).toEqual([
      expect.objectContaining({
        noticeKind: 'acknowledgment',
        status: 'queued',
      }),
    ]);
  });
});
