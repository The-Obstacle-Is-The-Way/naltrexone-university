import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CheckoutSessionCreateParams } from '@/src/adapters/shared/stripe-types';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { createTestRenewalTerms } from '@/src/application/test-helpers/renewal-terms';
import { createStripeCheckoutSession } from './stripe-checkout-sessions';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const HOUR_MS = 60 * 60 * 1000;

function sessionUrl(id: string): string {
  return `https://checkout.stripe.test/${id}`;
}

describe('createStripeCheckoutSession post-create reconciliation', () => {
  const appUserId = crypto.randomUUID();
  const input = {
    userId: appUserId,
    externalCustomerId: 'customer-existing-123',
    ...createTestRenewalTerms('monthly'),
    successUrl: 'https://app/success',
    cancelUrl: 'https://app/cancel',
  };
  const priceIds = {
    monthly: 'monthly-price-id',
    annual: 'annual-price-id',
  } as const;
  const fixedNowMs = 1_700_000_000_000;

  // The fake reads this clock when it creates a Session (its `created` second
  // and 24h `expires_at`); each case moves it only while staging the racer.
  let fakeNowMs = fixedNowMs;

  function createFake(): FakeStripeCheckoutClient {
    fakeNowMs = fixedNowMs;
    return new FakeStripeCheckoutClient(() => fakeNowMs);
  }

  // The only Stripe call between the adapter's create and its reconcile
  // listing is the post-create retrieval, so a racing open Session for the
  // same customer is created there, once, from the adapter's own create
  // params under the requested clock. The reconcile listing then sees it;
  // the preflight listing (limit 1, before the create) never did.
  function stageRacingSession(
    stripe: FakeStripeCheckoutClient,
    racerClockMs: number,
    racerParams: (
      params: CheckoutSessionCreateParams,
    ) => CheckoutSessionCreateParams = (params) => params,
  ): void {
    let staged = false;
    stripe.setRetrieveOverride(async (session) => {
      if (staged) return session;
      staged = true;
      const params = stripe.createCalls[0]?.params;
      if (!params) throw new Error('Expected the adapter create params');
      const before = fakeNowMs;
      fakeNowMs = racerClockMs;
      await stripe.checkout.sessions.create(racerParams(params), {
        idempotencyKey: `race:${randomUUID()}`,
      });
      fakeNowMs = before;
      return session;
    });
  }

  function createCheckout(
    stripe: FakeStripeCheckoutClient,
    logger: FakeLogger,
    nowMs: () => number = () => fixedNowMs,
  ): Promise<{ url: string }> {
    return createStripeCheckoutSession({
      stripe,
      input,
      priceIds,
      logger,
      operationalAlerts: new FakeOperationalAlerts(),
      nowMs,
    });
  }

  it('continues the reconcile when a superseded Session has already expired', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    // Same second as the created Session: the tie goes to the larger id, so
    // the racer `cs_fake_2` is canonical and `cs_fake_1` is superseded.
    stageRacingSession(stripe, fixedNowMs);
    // The superseded Session expires just before the reconcile expires it,
    // so the fake refuses the expire as Stripe does (BUG-343).
    stripe.setExpireFault((sessionId) => {
      stripe.markExpired(sessionId);
    });

    await expect(createCheckout(stripe, logger)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });
    await expect(
      stripe.checkout.sessions.retrieve('cs_fake_1'),
    ).resolves.toEqual(
      expect.objectContaining({ status: 'expired', url: null }),
    );

    expect(stripe.expireCalls).toEqual([{ sessionId: 'cs_fake_1' }]);
    expect(logger.infoCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          context: { sessionId: 'cs_fake_1', status: 'expired' },
          msg: 'Checkout session had already ended when it was expired',
        }),
      ]),
    );
  });

  it('throws when reconciliation cannot expire a superseded checkout session', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    stageRacingSession(stripe, fixedNowMs);
    stripe.setExpireFault(() => {
      throw new Error('expire transport failed');
    });

    await expect(createCheckout(stripe, logger)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Failed to reconcile open checkout sessions',
    });

    expect(logger.errorCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          msg: 'Failed to expire superseded checkout session',
        }),
      ]),
    );
  });

  it('uses the listed canonical session when the created session expires before reconciliation', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    // The racer is created twelve hours later, before the reconciliation clock
    // below reads hour 25: it is still open then (24h lifetime), while the
    // created Session, 25 hours old, has expired.
    stageRacingSession(stripe, fixedNowMs + 12 * HOUR_MS);
    const nowValues = [fixedNowMs, fixedNowMs + 25 * HOUR_MS];
    const nowMs = () => nowValues.shift() ?? fixedNowMs + 25 * HOUR_MS;

    await expect(createCheckout(stripe, logger, nowMs)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.expireCalls).toEqual([]);
  });

  it('leaves alone a Session the request set aside as ended, though the open listing still returns it', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    await createCheckout(stripe, logger);
    // The first Session reads as complete while Stripe's open listing still
    // returns it, renewal metadata and all: the request sets it aside and
    // creates another, and the reconcile must not take it for an open one.
    stripe.setRetrieveOverride((session) =>
      session.id === 'cs_fake_1' ? { ...session, status: 'complete' } : session,
    );

    await expect(createCheckout(stripe, logger)).resolves.toEqual({
      url: sessionUrl('cs_fake_2'),
    });

    expect(stripe.expireCalls).toEqual([]);
  });

  it('refuses when the created Session expires before reconciliation and no other Session is open', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    // The clock passes the Session's 24-hour expiry between the adapter's
    // own check and the reconcile: nothing live is left to hand back.
    const nowValues = [fixedNowMs, fixedNowMs + 25 * HOUR_MS];
    const nowMs = () => nowValues.shift() ?? fixedNowMs + 25 * HOUR_MS;

    await expect(createCheckout(stripe, logger, nowMs)).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe Checkout Session is expired or inactive',
    });

    expect(stripe.expireCalls).toEqual([]);
  });

  // BUG-385: a racing Session that offers more than cards, such as one an
  // older deployment opened, is never handed back; it is expired.
  it('expires a racing Session that offers more than cards and keeps the card-only one', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    stripe.setAccountPaymentMethodTypes(['card', 'cashapp']);
    // Same second: the racer `cs_fake_2`, the larger id, would otherwise be
    // canonical.
    stageRacingSession(stripe, fixedNowMs, (params) => {
      const moreThanCards = structuredClone(params);
      delete moreThanCards.allowed_payment_method_types;
      return moreThanCards;
    });

    await expect(createCheckout(stripe, logger)).resolves.toEqual({
      url: sessionUrl('cs_fake_1'),
    });

    expect(stripe.expireCalls).toEqual([{ sessionId: 'cs_fake_2' }]);
  });

  it('ignores inactive listed sessions when choosing the canonical checkout session', async () => {
    const logger = new FakeLogger();
    const stripe = createFake();
    // Created a day earlier, the racer's `expires_at` equals the frozen now,
    // so the reconciliation treats it as inactive and keeps the created one.
    stageRacingSession(stripe, fixedNowMs - 24 * HOUR_MS);

    await expect(createCheckout(stripe, logger)).resolves.toEqual({
      url: sessionUrl('cs_fake_1'),
    });

    expect(stripe.expireCalls).toEqual([]);
  });
});
