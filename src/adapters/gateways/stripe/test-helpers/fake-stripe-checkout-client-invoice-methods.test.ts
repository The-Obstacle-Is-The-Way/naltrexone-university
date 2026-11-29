import { describe, expect, it } from 'vitest';
import { FakeStripeCheckoutClient } from './fake-stripe-checkout-client';

// BUG-385's invoice step reads a Subscription with its default payment method
// and its customer's invoice default expanded, then sets the Subscription's
// invoice payment methods. The contract's seventeenth scenario proves these
// against TEST mode.
const SUBSCRIPTION_EXPAND = [
  'default_payment_method',
  'customer.invoice_settings.default_payment_method',
];

function seededTrial(stripe: FakeStripeCheckoutClient, customer: string) {
  stripe.seedSubscription({
    id: 'sub_invoice',
    customer,
    status: 'trialing',
    default_payment_method: null,
  });
}

describe('FakeStripeCheckoutClient Subscription invoice payment methods', () => {
  it("sets a Subscription's invoice payment methods and reads them back", async () => {
    const stripe = new FakeStripeCheckoutClient();
    seededTrial(stripe, stripe.seedCustomer({}));

    const before = await stripe.subscriptions.retrieve('sub_invoice');
    const updated = await stripe.subscriptions.update('sub_invoice', {
      payment_settings: { payment_method_types: ['card'] },
    });
    const after = await stripe.subscriptions.retrieve('sub_invoice');

    expect(before).toMatchObject({
      payment_settings: { payment_method_types: null },
    });
    expect(updated).toMatchObject({
      payment_settings: { payment_method_types: ['card'] },
    });
    expect(after).toMatchObject({
      payment_settings: { payment_method_types: ['card'] },
    });
    expect(stripe.subscriptions.updateCalls).toEqual([
      {
        subscriptionId: 'sub_invoice',
        params: { payment_settings: { payment_method_types: ['card'] } },
      },
    ]);
  });

  it("expands the Subscription's default and its customer's invoice default to their payment methods", async () => {
    const stripe = new FakeStripeCheckoutClient();
    const customer = stripe.seedCustomer(
      {},
      { invoiceDefaultPaymentMethod: 'pm_link' },
    );
    stripe.seedPaymentMethod({ id: 'pm_card', customer });
    stripe.seedPaymentMethod({ id: 'pm_link', customer, type: 'link' });
    stripe.seedSubscription({
      id: 'sub_invoice',
      customer,
      status: 'active',
      default_payment_method: 'pm_card',
    });

    const expanded = await stripe.subscriptions.retrieve('sub_invoice', {
      expand: SUBSCRIPTION_EXPAND,
    });

    expect(expanded).toMatchObject({
      default_payment_method: { id: 'pm_card', type: 'card' },
      customer: {
        id: customer,
        invoice_settings: {
          default_payment_method: { id: 'pm_link', type: 'link' },
        },
      },
    });
  });

  it('leaves the default and the customer as ids when nothing is expanded', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const customer = stripe.seedCustomer(
      {},
      { invoiceDefaultPaymentMethod: 'pm_card' },
    );
    stripe.seedPaymentMethod({ id: 'pm_card', customer });
    stripe.seedSubscription({
      id: 'sub_invoice',
      customer,
      status: 'active',
      default_payment_method: 'pm_card',
    });

    const retrieved = await stripe.subscriptions.retrieve('sub_invoice');

    expect(retrieved).toMatchObject({
      default_payment_method: 'pm_card',
      customer,
    });
  });

  it('expands a customer with no invoice default to a null default', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const customer = stripe.seedCustomer({});
    seededTrial(stripe, customer);

    const expanded = await stripe.subscriptions.retrieve('sub_invoice', {
      expand: SUBSCRIPTION_EXPAND,
    });

    expect(expanded).toMatchObject({
      default_payment_method: null,
      customer: {
        id: customer,
        invoice_settings: { default_payment_method: null },
      },
    });
  });

  // Stripe's Delete a customer: it "immediately cancels any active
  // subscriptions on the customer".
  it("cancels a deleted customer's Subscriptions and expands the customer as deleted", async () => {
    const stripe = new FakeStripeCheckoutClient();
    const customer = stripe.seedCustomer({});
    seededTrial(stripe, customer);

    stripe.deleteCustomer(customer);
    const expanded = await stripe.subscriptions.retrieve('sub_invoice', {
      expand: SUBSCRIPTION_EXPAND,
    });

    expect(expanded).toMatchObject({
      status: 'canceled',
      customer: { id: customer, deleted: true },
    });
  });

  // The fake will not invent a Customer for an expansion.
  it('refuses to expand a customer it does not hold', async () => {
    const stripe = new FakeStripeCheckoutClient();
    seededTrial(stripe, 'cus_unseeded');

    await expect(
      stripe.subscriptions.retrieve('sub_invoice', {
        expand: SUBSCRIPTION_EXPAND,
      }),
    ).rejects.toThrow(
      'FakeStripeCheckoutClient holds no Customer cus_unseeded to expand',
    );
  });
});
