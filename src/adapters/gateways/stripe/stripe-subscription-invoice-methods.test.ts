import { describe, expect, it } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import {
  readSubscriptionInvoicePaymentMethods,
  restrictSubscriptionInvoicesToCards,
  SUBSCRIPTION_INVOICE_EXPAND,
} from './stripe-subscription-invoice-methods';
import {
  FakeStripeCheckoutClient,
  type SeededSubscription,
} from './test-helpers/fake-stripe-checkout-client';

const CARD_ONLY = { payment_settings: { payment_method_types: ['card'] } };

// A customer, its card and the Subscription under test. `customerDefault`
// and `subscriptionDefault` name PaymentMethods by type.
function arrange(input: {
  status?: string;
  subscriptionDefault?: 'card' | 'link' | null;
  customerDefault?: 'card' | 'link' | null;
  paymentMethodTypes?: string[] | null;
}): FakeStripeCheckoutClient {
  const stripe = new FakeStripeCheckoutClient();
  const customerDefault = input.customerDefault ?? null;
  const customer = stripe.seedCustomer(
    {},
    customerDefault
      ? { invoiceDefaultPaymentMethod: `pm_${customerDefault}` }
      : {},
  );
  stripe.seedPaymentMethod({ id: 'pm_card', customer });
  stripe.seedPaymentMethod({ id: 'pm_link', customer, type: 'link' });
  const subscriptionDefault = input.subscriptionDefault ?? null;
  const subscription: SeededSubscription = {
    id: 'sub_123',
    customer,
    status: input.status ?? 'active',
    default_payment_method: subscriptionDefault
      ? `pm_${subscriptionDefault}`
      : null,
  };
  stripe.seedSubscription(
    input.paymentMethodTypes === undefined
      ? subscription
      : {
          ...subscription,
          payment_settings: { payment_method_types: input.paymentMethodTypes },
        },
  );
  return stripe;
}

function restrict(stripe: FakeStripeCheckoutClient, logger = new FakeLogger()) {
  return restrictSubscriptionInvoicesToCards({
    stripe,
    externalSubscriptionId: 'sub_123',
    logger,
  });
}

type NonCardDefaultCase = {
  subscriptionDefault: 'card' | 'link';
  customerDefault?: 'card' | 'link';
};

const NON_CARD_DEFAULT_CASES: Array<[string, NonCardDefaultCase]> = [
  ['its own default', { subscriptionDefault: 'link' }],
  [
    "its customer's invoice default",
    { subscriptionDefault: 'card', customerDefault: 'link' },
  ],
];

// BUG-385: Stripe pays a Subscription's invoices from its own
// payment_settings list ahead of the Dashboard's invoice default
// configuration, recovery flows included, so the app sets that list to cards.
describe('restrictSubscriptionInvoicesToCards', () => {
  it("reads the Subscription with its default and its customer's invoice default expanded", async () => {
    const stripe = arrange({});

    await restrict(stripe);

    expect(SUBSCRIPTION_INVOICE_EXPAND).toEqual([
      'default_payment_method',
      'customer.invoice_settings.default_payment_method',
    ]);
    expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
  });

  it.each([
    ['a trial with no payment method', { status: 'trialing' }],
    ['a Subscription paid by card', { subscriptionDefault: 'card' as const }],
    [
      'a Subscription whose customer pays invoices by card',
      { customerDefault: 'card' as const },
    ],
    [
      'a Subscription whose list names more than cards',
      {
        subscriptionDefault: 'card' as const,
        paymentMethodTypes: ['card', 'cashapp'],
      },
    ],
  ])(
    'sets card-only invoice payment methods on %s',
    {
      meta: {
        ruleProof: {
          file: 'src/adapters/gateways/stripe/stripe-subscription-invoice-methods.test.ts',
          title: 'sets card-only invoice payment methods on %s',
        },
      },
    },
    async (_label, input) => {
      const stripe = arrange(input);

      await restrict(stripe);

      // No idempotency key of the adapter's own: the update sets a fixed
      // value, and a key fixed per Subscription would replay a saved failure.
      expect(stripe.subscriptions.updateCalls).toEqual([
        { subscriptionId: 'sub_123', params: CARD_ONLY },
      ]);
      await expect(
        stripe.subscriptions.retrieve('sub_123'),
      ).resolves.toMatchObject(CARD_ONLY);
    },
  );

  it('leaves a Subscription whose list already reads only cards', async () => {
    const stripe = arrange({ paymentMethodTypes: ['card'] });

    await restrict(stripe);

    expect(stripe.subscriptions.updateCalls).toEqual([]);
  });

  // Stripe will not update an incomplete Checkout subscription either; the
  // event that follows its first payment sets the list.
  it.each(['canceled', 'incomplete_expired', 'incomplete'])(
    'leaves a Subscription in status %s, which Stripe will not update',
    async (status) => {
      const stripe = arrange({ status });

      await restrict(stripe);

      expect(stripe.subscriptions.updateCalls).toEqual([]);
    },
  );

  it.each(NON_CARD_DEFAULT_CASES)(
    'leaves a Subscription on the Dashboard configuration when %s is not a card, since its payments would fail',
    {
      meta: {
        ruleProof: {
          file: 'src/adapters/gateways/stripe/stripe-subscription-invoice-methods.test.ts',
          title:
            'leaves a Subscription on the Dashboard configuration when %s is not a card, since its payments would fail',
        },
      },
    },
    async (_label, input) => {
      const stripe = arrange(input);
      const logger = new FakeLogger();

      await restrict(stripe, logger);

      expect(stripe.subscriptions.updateCalls).toEqual([]);
      expect(logger.infoCalls).toEqual([
        {
          context: {
            externalSubscriptionId: 'sub_123',
            subscriptionDefaultType: input.subscriptionDefault,
            customerInvoiceDefaultType: input.customerDefault ?? null,
          },
          msg: "Left a subscription's invoice payment methods to the Dashboard: a default payment method is not a card",
        },
      ]);
    },
  );

  it('leaves a Subscription whose customer was deleted, which Stripe cancels', async () => {
    const stripe = arrange({});
    const [customer] = stripe.customers.seeded;
    stripe.deleteCustomer(customer?.id ?? '');

    await restrict(stripe);

    expect(stripe.subscriptions.updateCalls).toEqual([]);
  });

  // A lasting refusal or an answer it cannot read would fail every later
  // try too, so it must not keep failing the webhook that asked.
  it('logs a lasting refusal and gives up without failing', async () => {
    const stripe = arrange({});
    stripe.subscriptions.retrieveOverride = () => {
      throw Object.assign(new Error('No such subscription'), {
        statusCode: 404,
        code: 'resource_missing',
      });
    };
    const logger = new FakeLogger();

    await expect(restrict(stripe, logger)).resolves.toBeUndefined();

    expect(stripe.subscriptions.updateCalls).toEqual([]);
    expect(logger.errorCalls.map(({ msg }) => msg)).toEqual([
      "Could not set a subscription's invoice payment methods to cards; its invoices follow the Dashboard",
    ]);
  });

  it('logs an answer it cannot read and gives up without failing', async () => {
    const stripe = arrange({});
    // Stripe always sends a status; an empty one is an answer it could not
    // send.
    stripe.subscriptions.retrieveOverride = (subscription) => ({
      ...subscription,
      status: '',
    });
    const logger = new FakeLogger();

    await expect(restrict(stripe, logger)).resolves.toBeUndefined();

    expect(stripe.subscriptions.updateCalls).toEqual([]);
    expect(logger.errorCalls.map(({ msg }) => msg)).toEqual([
      "Could not set a subscription's invoice payment methods to cards; its invoices follow the Dashboard",
    ]);
  });

  it('fails when Stripe cannot be reached, so the delivery is sent again', async () => {
    const stripe = arrange({});
    const unreachable = new Error('socket hang up');
    stripe.subscriptions.retrieveOverride = () => {
      throw unreachable;
    };

    await expect(restrict(stripe)).rejects.toBe(unreachable);
  });
});

describe('readSubscriptionInvoicePaymentMethods', () => {
  it('reads the list, the status and both default types from an expanded Subscription', () => {
    expect(
      readSubscriptionInvoicePaymentMethods({
        id: 'sub_123',
        status: 'active',
        payment_settings: { payment_method_types: ['card'] },
        default_payment_method: { id: 'pm_card', type: 'card' },
        customer: {
          id: 'cus_123',
          invoice_settings: {
            default_payment_method: { id: 'pm_link', type: 'link' },
          },
        },
      }),
    ).toEqual({
      status: 'active',
      paymentMethodTypes: ['card'],
      subscriptionDefaultType: 'card',
      customerInvoiceDefaultType: 'link',
    });
  });

  // Stripe's reference marks payment_settings nullable; null means no list.
  it('reads a null payment_settings as no list', () => {
    expect(
      readSubscriptionInvoicePaymentMethods({
        id: 'sub_123',
        status: 'active',
        payment_settings: null,
        default_payment_method: null,
        customer: {
          id: 'cus_123',
          invoice_settings: { default_payment_method: null },
        },
      }),
    ).toEqual({
      status: 'active',
      paymentMethodTypes: null,
      subscriptionDefaultType: null,
      customerInvoiceDefaultType: null,
    });
  });

  it('reads a deleted customer as deleted', () => {
    expect(
      readSubscriptionInvoicePaymentMethods({
        id: 'sub_123',
        status: 'canceled',
        payment_settings: { payment_method_types: null },
        default_payment_method: null,
        customer: { id: 'cus_123', deleted: true },
      }),
    ).toEqual({
      status: 'canceled',
      paymentMethodTypes: null,
      subscriptionDefaultType: null,
      customerInvoiceDefaultType: null,
    });
  });

  it('refuses a Subscription read without its customer expanded', () => {
    expect(() =>
      readSubscriptionInvoicePaymentMethods({
        id: 'sub_123',
        status: 'active',
        payment_settings: { payment_method_types: null },
        default_payment_method: null,
        customer: 'cus_123',
      }),
    ).toThrow(
      'Stripe returned an unreadable Subscription for its invoice payment methods',
    );
  });
});
