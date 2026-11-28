import { describe, expect, it } from 'vitest';
import type { CheckoutSessionCreateParams } from '@/src/adapters/shared/stripe-types';
import { FakeStripeCheckoutClient } from './fake-stripe-checkout-client';

const setupParams = {
  mode: 'setup',
  currency: 'usd',
  success_url: 'https://app.example.com/success',
  cancel_url: 'https://app.example.com/cancel',
} satisfies CheckoutSessionCreateParams;

const subscriptionParams = {
  mode: 'subscription',
  customer: 'cus_test',
  line_items: [{ price: 'price_monthly', quantity: 1 }],
  success_url: 'https://app.example.com/success',
  cancel_url: 'https://app.example.com/cancel',
} satisfies CheckoutSessionCreateParams;

const modeParams = [
  ['setup', setupParams],
  ['subscription', subscriptionParams],
] as const;

describe('FakeStripeCheckoutClient offered payment methods', () => {
  // BUG-385: Stripe offers the methods the account enables, narrowed by the
  // Session's allow-list. The fake's account enables only cards until a case
  // says otherwise.
  it.each(modeParams)(
    'reports only cards for a %s Session when the account enables only cards',
    async (mode, params) => {
      const stripe = new FakeStripeCheckoutClient();

      const session = await stripe.checkout.sessions.create(params, {
        idempotencyKey: `key_${mode}`,
      });

      expect(session.payment_method_types).toEqual(['card']);
    },
  );

  it.each(modeParams)(
    'reports every method the account enables for a %s Session with no allow-list',
    async (mode, params) => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.setAccountPaymentMethodTypes(['card', 'cashapp', 'klarna']);

      const session = await stripe.checkout.sessions.create(params, {
        idempotencyKey: `key_${mode}`,
      });

      expect(session.payment_method_types).toEqual([
        'card',
        'cashapp',
        'klarna',
      ]);
    },
  );

  it.each(modeParams)(
    'narrows a %s Session to its allow-list, on retrieve and list too',
    async (mode, params) => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.setAccountPaymentMethodTypes(['card', 'cashapp', 'klarna']);

      const session = await stripe.checkout.sessions.create(
        { ...params, allowed_payment_method_types: ['card'] },
        { idempotencyKey: `key_${mode}` },
      );

      expect(session.payment_method_types).toEqual(['card']);
      const retrieved = await stripe.checkout.sessions.retrieve(session.id);
      expect(retrieved.payment_method_types).toEqual(['card']);
      if (mode === 'subscription') {
        const listed = await stripe.checkout.sessions.list({
          customer: subscriptionParams.customer,
          limit: 1,
        });
        expect(listed.data[0]?.payment_method_types).toEqual(['card']);
      }
    },
  );

  it('keeps the stored and replayed methods out of reach of a create-response override', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const options = { idempotencyKey: 'key_override_methods' };
    stripe.setCreateResponseOverride((session) => {
      session.payment_method_types?.push('cashapp');
      return session;
    });

    const created = await stripe.checkout.sessions.create(
      subscriptionParams,
      options,
    );

    expect(created.payment_method_types).toEqual(['card', 'cashapp']);
    stripe.setCreateResponseOverride(null);
    const replayed = await stripe.checkout.sessions.create(
      subscriptionParams,
      options,
    );
    expect(replayed.payment_method_types).toEqual(['card']);
    const retrieved = await stripe.checkout.sessions.retrieve(created.id);
    expect(retrieved.payment_method_types).toEqual(['card']);
  });

  it('keeps the methods a Session was created with when the account changes later', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.setAccountPaymentMethodTypes(['card', 'cashapp']);
    const session = await stripe.checkout.sessions.create(subscriptionParams, {
      idempotencyKey: 'key_subscription',
    });

    stripe.setAccountPaymentMethodTypes(['card']);

    const retrieved = await stripe.checkout.sessions.retrieve(session.id);
    expect(retrieved.payment_method_types).toEqual(['card', 'cashapp']);
  });
});
