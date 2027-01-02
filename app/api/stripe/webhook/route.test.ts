import { describe, expect, it, vi } from 'vitest';
import type { StripeWebhookRouteContainer } from '@/app/api/stripe/webhook/handler';
import { createWebhookHandler } from '@/app/api/stripe/webhook/handler';
import type {
  StripeWebhookDeps,
  StripeWebhookTransaction,
} from '@/src/adapters/controllers/stripe-webhook-controller';
import { createStripeWebhookRenewalAcknowledgmentTestDeps } from '@/src/adapters/controllers/test-helpers/stripe-webhook-renewal-acknowledgment';
import { ApplicationError } from '@/src/application/errors';
import type { RateLimiter } from '@/src/application/ports/gateways';
import type { FailedWebhookKind } from '@/src/application/ports/operational-alerts';
import {
  FakeLogger,
  FakePaymentGateway,
  FakeRateLimiter,
  FakeRenewalConsentRecordRepository,
  FakeStripeCustomerRepository,
  FakeStripeEventRepository,
  FakeSubscriptionRepository,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';

function createPaymentGateway(): FakePaymentGateway {
  return new FakePaymentGateway({
    externalCustomerId: 'cus_123',
    checkoutUrl: 'https://stripe/checkout',
    portalUrl: 'https://stripe/portal',
    webhookResult: { eventId: 'evt_1', type: 'test' },
  });
}

// `rateLimit` scripts the limiter's next answer: a refusal, or an error to
// throw. Without it the limiter admits the request.
function createTestDeps(
  rateLimit?: ConstructorParameters<typeof FakeRateLimiter>[0],
) {
  const routeLogger = new FakeLogger();
  const rateLimiter = new FakeRateLimiter(rateLimit);
  const tx = {
    stripeEvents: new FakeStripeEventRepository(),
    subscriptions: new FakeSubscriptionRepository(),
    stripeCustomers: new FakeStripeCustomerRepository(),
    trialPaymentMethodSetupOperations:
      new FakeTrialPaymentMethodSetupOperationRepository(),
    renewalConsentRecords: new FakeRenewalConsentRecordRepository(),
    ...createStripeWebhookRenewalAcknowledgmentTestDeps().transaction,
  } satisfies StripeWebhookTransaction;

  const logger = new FakeLogger();
  const transactions: StripeWebhookTransaction[] = [];
  const deps: StripeWebhookDeps = {
    paymentGateway: createPaymentGateway(),
    subscriptionVersions: tx.subscriptions,
    logger,
    now: () => new Date('2026-02-01T00:00:00.000Z'),
    ...createStripeWebhookRenewalAcknowledgmentTestDeps().webhook,
    transaction: async (fn) => {
      transactions.push(tx);
      return fn(tx);
    },
  };

  const createStripeWebhookDeps = vi.fn(() => deps);
  const createRateLimiter = vi.fn<() => RateLimiter>(() => rateLimiter);
  const createContainer = vi.fn<() => StripeWebhookRouteContainer>(() => ({
    logger: routeLogger,
    createStripeWebhookDeps,
    createRateLimiter,
  }));

  const processStripeWebhook = vi.fn();
  const alerts: FailedWebhookKind[] = [];

  return {
    POST: createWebhookHandler(
      createContainer,
      processStripeWebhook,
      async (kind) => {
        alerts.push(kind);
      },
    ),
    createContainer,
    processStripeWebhook,
    alerts,
    routeLogger,
    createStripeWebhookDeps,
    createRateLimiter,
    deps,
    tx,
    transactions,
  };
}

function signedRequest(): Request {
  return new Request('http://localhost/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 'sig_1' },
    body: 'raw',
  });
}

describe('POST /api/stripe/webhook', () => {
  it('returns 400 when stripe-signature header is missing', async () => {
    const { POST, createContainer, processStripeWebhook } = createTestDeps();

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        body: 'raw',
      }),
    );

    expect(res.status).toBe(400);
    expect(createContainer).not.toHaveBeenCalled();
    expect(processStripeWebhook).not.toHaveBeenCalled();
  });

  it('returns 200 and received=true when processing succeeds', async () => {
    const { POST, processStripeWebhook, createStripeWebhookDeps, deps } =
      createTestDeps();
    processStripeWebhook.mockResolvedValue(undefined);

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ received: true });
    expect(createStripeWebhookDeps).toHaveBeenCalledTimes(1);
    expect(processStripeWebhook).toHaveBeenCalledWith(deps, {
      rawBody: 'raw',
      signature: 'sig_1',
    });
  });

  it('returns 400 when signature verification fails', async () => {
    const { POST, processStripeWebhook, routeLogger } = createTestDeps();

    processStripeWebhook.mockRejectedValue(
      new ApplicationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Invalid webhook signature',
      ),
    );

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: 'Webhook validation failed',
    });
    // BUG-325: anyone can send a bad signature, so it is a warning; a bad
    // payload behind a valid signature stays an error.
    expect(routeLogger.warnCalls).toEqual([
      {
        context: {
          error: {
            name: 'ApplicationError',
            code: 'INVALID_WEBHOOK_SIGNATURE',
          },
        },
        msg: 'Stripe webhook signature verification failed',
      },
    ]);
    expect(routeLogger.errorCalls).toEqual([]);
  });

  it('returns 400 when payload validation fails', async () => {
    const { POST, processStripeWebhook, routeLogger } = createTestDeps();

    processStripeWebhook.mockRejectedValue(
      new ApplicationError('INVALID_WEBHOOK_PAYLOAD', 'Invalid payload'),
    );

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: 'Webhook validation failed',
    });
    expect(routeLogger.errorCalls).toEqual([
      {
        context: {
          error: {
            name: 'ApplicationError',
            code: 'INVALID_WEBHOOK_PAYLOAD',
          },
        },
        msg: 'Stripe webhook validation failed',
      },
    ]);
  });

  it('returns 429 when rate limited', async () => {
    const { POST, processStripeWebhook } = createTestDeps({
      success: false,
      limit: 1000,
      remaining: 0,
      retryAfterSeconds: 60,
    });

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(res.headers.get('X-RateLimit-Limit')).toBe('1000');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(processStripeWebhook).not.toHaveBeenCalled();
  });

  it('returns 503 when rate limiter throws', async () => {
    const { POST, processStripeWebhook, routeLogger } = createTestDeps(
      new Error('rate limiter down'),
    );

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: 'Rate limiter unavailable',
    });
    expect(processStripeWebhook).not.toHaveBeenCalled();
    expect(routeLogger.errorCalls).toEqual([
      {
        context: { error: { name: 'Error' } },
        msg: 'Stripe webhook rate limiter failed',
      },
    ]);
  });

  it('returns 503 when the rate limiter cannot be created', async () => {
    const { POST, processStripeWebhook, createRateLimiter, routeLogger } =
      createTestDeps();

    createRateLimiter.mockImplementation(() => {
      throw new Error('rate limiter cannot be built');
    });

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: 'Rate limiter unavailable',
    });
    expect(processStripeWebhook).not.toHaveBeenCalled();
    expect(routeLogger.errorCalls).toEqual([
      {
        context: { error: { name: 'Error' } },
        msg: 'Stripe webhook rate limiter failed',
      },
    ]);
  });

  it('returns 500 when processing fails unexpectedly', async () => {
    const { POST, routeLogger, processStripeWebhook } = createTestDeps();
    processStripeWebhook.mockRejectedValue(new Error('boom'));

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: 'Webhook processing failed',
    });
    expect(routeLogger.errorCalls).toEqual([
      { context: { error: { name: 'Error' } }, msg: 'Stripe webhook failed' },
    ]);
  });

  // DEBT-559: the failure is ours, so the owner hears of it. Anyone can send a
  // bad signature, so nobody hears of that.
  it.each([
    [
      'an event that we cannot read',
      new ApplicationError('INVALID_WEBHOOK_PAYLOAD', 'Invalid payload'),
      ['webhook_failed.stripe'],
    ],
    ['an event that we fail', new Error('boom'), ['webhook_failed.stripe']],
    [
      'a bad signature',
      new ApplicationError('INVALID_WEBHOOK_SIGNATURE', 'Bad signature'),
      [],
    ],
  ])('alerts as it should about %s', async (_case, error, expected) => {
    const { POST, alerts, processStripeWebhook } = createTestDeps();
    processStripeWebhook.mockRejectedValue(error);

    await POST(signedRequest());

    expect(alerts).toEqual(expected);
  });

  it('alerts when it cannot count the request, and not when there are too many', async () => {
    const broken = createTestDeps(new Error('no database'));
    const busy = createTestDeps({
      success: false,
      limit: 1000,
      remaining: 0,
      retryAfterSeconds: 60,
    });

    await broken.POST(signedRequest());
    await busy.POST(signedRequest());

    expect(broken.alerts).toEqual(['webhook_failed.stripe']);
    expect(busy.alerts).toEqual([]);
  });

  it('passes container-created deps into processStripeWebhook', async () => {
    const {
      POST,
      processStripeWebhook,
      createStripeWebhookDeps,
      deps,
      tx,
      transactions,
    } = createTestDeps();
    const received: StripeWebhookTransaction[] = [];
    processStripeWebhook.mockImplementation(
      async (inputDeps: StripeWebhookDeps) => {
        expect(inputDeps).toBe(deps);
        await inputDeps.transaction(async (transaction) => {
          received.push(transaction);
        });
      },
    );

    const res = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': 'sig_1' },
        body: 'raw',
      }),
    );

    expect(res.status).toBe(200);
    expect(createStripeWebhookDeps).toHaveBeenCalledTimes(1);
    expect(transactions).toEqual([tx]);
    expect(received).toEqual([tx]);
  });
});
