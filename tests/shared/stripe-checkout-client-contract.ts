import { randomUUID } from 'node:crypto';
import { assert, describe, expect, it, vi } from 'vitest';
import { createStripeCheckoutSession } from '@/src/adapters/gateways/stripe/stripe-checkout-sessions';
import { listStripeBlockingCustomerSubscriptions } from '@/src/adapters/gateways/stripe/stripe-customer-subscriptions';
import { stripeSeconds } from '@/src/adapters/gateways/stripe/stripe-dated-trial';
import {
  CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS,
  paymentMethodsOn,
} from '@/src/adapters/gateways/stripe/stripe-payment-method-configurations';
import { portalConfigurationParams } from '@/src/adapters/gateways/stripe/stripe-portal-configurations';
import {
  readSubscriptionInvoicePaymentMethods,
  restrictSubscriptionInvoicesToCards,
  SUBSCRIPTION_INVOICE_EXPAND,
} from '@/src/adapters/gateways/stripe/stripe-subscription-invoice-methods';
import { stripeSubscriptionSchema } from '@/src/adapters/gateways/stripe/stripe-webhook-schemas';
import { createGateway } from '@/src/adapters/gateways/test-helpers/stripe-payment-gateway-fixtures';
import type {
  CheckoutSessionCreateParams,
  CustomerSearchParams,
  StripeBillingPortalConfiguration,
  StripeClient,
  StripeCustomerSearchResult,
  StripePaymentMethodConfiguration,
} from '@/src/adapters/shared/stripe-types';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { createTestRenewalTerms } from '@/src/application/test-helpers/renewal-terms';
import { quoteTrialEnd } from '@/src/domain/services';
import { STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES } from './stripe-checkout-client-contract-cases';

type ContractSuite = (name: string, factory: () => void) => void;
type ContractCase = (
  name: string,
  run: () => Promise<void>,
  timeoutMs?: number,
) => unknown;

type PaymentOrSubscriptionParams = Extract<
  CheckoutSessionCreateParams,
  { customer: string }
>;

// Every contract Session and Subscription is for one price, so a case reads
// it without a guard.
type SubscriptionParams = Omit<
  PaymentOrSubscriptionParams,
  'mode' | 'line_items'
> & {
  mode: 'subscription';
  line_items: [PaymentOrSubscriptionParams['line_items'][number]];
};

type StripeSubscriptionsClient = NonNullable<StripeClient['subscriptions']>;

type StripeCustomersClient = StripeClient['customers'];

type StripePaymentMethodsClient = NonNullable<StripeClient['paymentMethods']>;

// Stripe indexes a new Customer for Search after a delay, normally under a
// minute. The real half shares one 60-second visibility bound across the
// case's reads, so this budget covers that wait plus the requests.
const CUSTOMER_SEARCH_CASE_TIMEOUT_MS = 120_000;

// The blocking-Subscriptions case maps the harness price to the monthly plan;
// no Subscription it seeds carries this one.
const UNUSED_ANNUAL_PRICE_ID = 'price_contract_unused_annual';
export const CONTRACT_OWNER = 'stripe-provider-contract';
// Stripe's shortest billing interval is a day, and its longest here a leap
// year.
const DAY_MS = 24 * 60 * 60 * 1000;
const LONGEST_BILLING_PERIOD_MS = 366 * DAY_MS;
const OPEN_SESSION_LISTING_LIMIT = 10;

// The port marks list, cancel, update and detach optional; both halves
// implement them, so the contract requires them instead of guarding at run
// time.
export type StripeCheckoutClientContractHarness = {
  gatewayClient: StripeClient;
  sessions: StripeClient['checkout']['sessions'];
  subscriptions: StripeSubscriptionsClient &
    Required<Pick<StripeSubscriptionsClient, 'list' | 'cancel' | 'update'>>;
  paymentMethods: Required<StripePaymentMethodsClient>;
  customers: Required<Pick<StripeCustomersClient, 'search' | 'retrieve'>>;
  portalConfigurations: StripeClient['billingPortal']['configurations'];
  paymentMethodConfigurations: StripeClient['paymentMethodConfigurations'];
  // Deactivates a payment-method configuration, as the Dashboard or cleanup
  // would; the adapter never deactivates one.
  deactivatePaymentMethodConfiguration(id: string): Promise<void>;
  subscriptionParams: SubscriptionParams;
  advanceCreationTime(): Promise<void>;
  // Creates one active Subscription for the harness customer and returns
  // its id and customer; the real half charges the TEST price with a test
  // card, the fake seeds it.
  seedSubscription(options?: {
    omitUserId: true;
  }): Promise<{ id: string; customer: string }>;
  // Change the fixture outside the gateway, as a Stripe customer could.
  scheduleCancellation(id: string, when: number | 'period_end'): Promise<void>;
  // Creates one more Subscription for the same customer and cancels it, so
  // the listing's status filters can be observed against a canceled one.
  seedCanceledSubscription(): Promise<{ id: string; customer: string }>;
  // Creates one card PaymentMethod attached to no customer; the real half
  // creates it from a TEST card token, the fake seeds it.
  seedPaymentMethod(): Promise<{ id: string }>;
  // Creates one Customer whose metadata user_id is the given value; the real
  // half creates it in TEST mode, the fake seeds it.
  seedCustomer(userId: string): Promise<{ id: string }>;
  // Deletes a Customer seedCustomer made; the real half deletes it in TEST
  // mode, the fake marks it deleted.
  deleteCustomer(customerId: string): Promise<void>;
  // Searches until a read returns at least `minimum` Customers and hands that
  // read back. A new Customer reaches Search after a delay, and in TEST mode a
  // later read can briefly miss one an earlier read returned, so the real half
  // polls within one bound shared by the case's reads; the fake is immediately
  // consistent and reads once.
  searchUntil(
    params: CustomerSearchParams,
    minimum: number,
  ): Promise<StripeCustomerSearchResult>;
  cleanup(): Promise<void>;
};

type ContractScenario = {
  name: (typeof STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES)[number];
  timeoutMs?: number;
  run(harness: StripeCheckoutClientContractHarness): Promise<void>;
};

function idempotencyKey(label: string): string {
  return `debt472_${label}_${randomUUID()}`;
}

function changedSuccessUrl(
  params: StripeCheckoutClientContractHarness['subscriptionParams'],
): StripeCheckoutClientContractHarness['subscriptionParams'] {
  return {
    ...params,
    success_url: 'https://app.example.com/a-different-success',
  };
}

// Compares ids without printing them in a failure message.
function hasExactlyIds(
  result: StripeCustomerSearchResult,
  ids: readonly string[],
): boolean {
  const found = result.data.map((customer) => customer.id).sort();
  const expected = [...ids].sort();
  return (
    found.length === expected.length &&
    expected.every((id, index) => found[index] === id)
  );
}

function byUserId(userId: string, limit: number): CustomerSearchParams {
  return { query: `metadata['user_id']:'${userId}'`, limit };
}

function readErrorField(error: unknown, field: string): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  return Reflect.get(error, field);
}

const STRIPE_REQUEST_ID = /^req_[A-Za-z0-9]+$/;

// Since stripe-node 23.2.0 an API error's message is Stripe's text behind the
// response's request ID: `[req_…] <text>`. Returns Stripe's text, or null
// when the message does not carry its own request ID that way, so each
// refusal pins the prefix and the text on both sides.
function readRefusalText(error: unknown): string | null {
  const message = readErrorField(error, 'message');
  const requestId = readErrorField(error, 'requestId');
  if (typeof message !== 'string' || typeof requestId !== 'string') return null;
  if (!STRIPE_REQUEST_ID.test(requestId)) return null;
  const prefix = `[${requestId}] `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : null;
}

const stripeCheckoutClientContractScenarios: readonly ContractScenario[] = [
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[0],
    async run(harness) {
      const options = { idempotencyKey: idempotencyKey('frozen_replay') };
      const first = await harness.sessions.create(
        harness.subscriptionParams,
        options,
      );
      await harness.sessions.expire(first.id);

      const replay = await harness.sessions.create(
        harness.subscriptionParams,
        options,
      );
      const live = await harness.sessions.retrieve(first.id);

      expect(replay.id === first.id).toBe(true);
      expect(replay.status).toBe(first.status);
      expect(replay.url).toBe(first.url);
      expect(live.id === first.id).toBe(true);
      expect(live.status).toBe('expired');
      expect(live.url).toBeNull();
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[1],
    async run(harness) {
      const first = await harness.sessions.create(harness.subscriptionParams, {
        idempotencyKey: idempotencyKey('page_first'),
      });
      await harness.advanceCreationTime();
      const second = await harness.sessions.create(harness.subscriptionParams, {
        idempotencyKey: idempotencyKey('page_second'),
      });
      await harness.advanceCreationTime();
      const third = await harness.sessions.create(harness.subscriptionParams, {
        idempotencyKey: idempotencyKey('page_third'),
      });

      const firstPage = await harness.sessions.list({
        customer: harness.subscriptionParams.customer,
        limit: 2,
      });
      const cursor = firstPage.data[1]?.id;
      expect(cursor).toBeTypeOf('string');
      if (!cursor) throw new Error('Contract first page omitted its cursor');
      const secondPage = await harness.sessions.list({
        customer: harness.subscriptionParams.customer,
        limit: 2,
        starting_after: cursor,
      });

      expect(firstPage.data).toHaveLength(2);
      expect(firstPage.data[0]?.id === third.id).toBe(true);
      expect(firstPage.data[1]?.id === second.id).toBe(true);
      expect(firstPage.has_more).toBe(true);
      expect(secondPage.data).toHaveLength(1);
      expect(secondPage.data[0]?.id === first.id).toBe(true);
      expect(secondPage.has_more).toBe(false);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[2],
    async run(harness) {
      const session = await harness.sessions.create(
        harness.subscriptionParams,
        { idempotencyKey: idempotencyKey('terminal_visibility') },
      );
      await harness.sessions.expire(session.id);

      const listed = await harness.sessions.list({
        customer: harness.subscriptionParams.customer,
        limit: 100,
      });

      expect(
        listed.data.some(
          (candidate) =>
            candidate.id === session.id && candidate.status === 'expired',
        ),
      ).toBe(true);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[3],
    async run(harness) {
      const options = { idempotencyKey: idempotencyKey('param_mismatch') };
      await harness.sessions.create(harness.subscriptionParams, options);

      let caught: unknown;
      try {
        await harness.sessions.create(
          changedSuccessUrl(harness.subscriptionParams),
          options,
        );
      } catch (error) {
        caught = error;
      }

      expect(readErrorField(caught, 'type')).toBe('StripeIdempotencyError');
      expect(readErrorField(caught, 'rawType')).toBe('idempotency_error');
      expect(readErrorField(caught, 'statusCode')).toBe(400);
      const text = readRefusalText(caught);
      expect(text?.toLowerCase().includes('same parameters')).toBe(true);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[4],
    async run(harness) {
      const list = harness.subscriptions.list;
      const seeded = await harness.seedSubscription();
      const canceledSeed = await harness.seedCanceledSubscription();

      // Stripe lists full Subscription objects; the port reads id and status.
      const all = await list.call(harness.subscriptions, {
        customer: seeded.customer,
        status: 'all',
        limit: 10,
      });
      expect(all.data).toHaveLength(2);
      expect(all.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: seeded.id, status: 'active' }),
          expect.objectContaining({ id: canceledSeed.id, status: 'canceled' }),
        ]),
      );
      // Without a status, Stripe lists every Subscription except canceled ones.
      const byDefault = await list.call(harness.subscriptions, {
        customer: seeded.customer,
        limit: 10,
      });
      expect(byDefault.data).toHaveLength(1);
      expect(byDefault.data[0]).toEqual(
        expect.objectContaining({ id: seeded.id, status: 'active' }),
      );
      const canceled = await list.call(harness.subscriptions, {
        customer: seeded.customer,
        status: 'canceled',
        limit: 10,
      });
      expect(canceled.data).toHaveLength(1);
      expect(canceled.data[0]).toEqual(
        expect.objectContaining({ id: canceledSeed.id, status: 'canceled' }),
      );

      const retrieved = (await harness.subscriptions.retrieve(seeded.id)) as {
        id?: string;
        customer?: string;
        status?: string;
        metadata?: Record<string, string>;
        items?: { data?: Array<{ price?: { id?: string } }> };
      };
      expect(retrieved).toEqual(
        expect.objectContaining({
          id: seeded.id,
          customer: seeded.customer,
          status: 'active',
        }),
      );
      expect(retrieved.metadata?.user_id).toBe('debt472_contract_user');
      expect(retrieved.items?.data?.[0]?.price?.id).toBe(
        harness.subscriptionParams.line_items[0]?.price,
      );
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[5],
    async run(harness) {
      const { cancel, list } = harness.subscriptions;
      const seeded = await harness.seedSubscription();

      // Stripe ignores idempotency keys on DELETE, so reusing the first
      // cancel's key below does not replay its result.
      const options = { idempotencyKey: idempotencyKey('cancel') };
      const canceled = await cancel.call(
        harness.subscriptions,
        seeded.id,
        undefined,
        options,
      );
      expect(canceled).toEqual(
        expect.objectContaining({ id: seeded.id, status: 'canceled' }),
      );
      // A canceled Subscription stays retrievable and leaves the default
      // listing.
      await expect(harness.subscriptions.retrieve(seeded.id)).resolves.toEqual(
        expect.objectContaining({ id: seeded.id, status: 'canceled' }),
      );
      const byDefault = await list.call(harness.subscriptions, {
        customer: seeded.customer,
        limit: 10,
      });
      expect(byDefault.data).toHaveLength(0);

      // Stripe rejects a second cancel, even under the same idempotency key,
      // as though the Subscription did not exist; the message names the id.
      let caught: unknown;
      try {
        await cancel.call(harness.subscriptions, seeded.id, undefined, options);
      } catch (error) {
        caught = error;
      }
      expect(readErrorField(caught, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(caught, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(caught, 'code')).toBe('resource_missing');
      expect(readErrorField(caught, 'statusCode')).toBe(404);
      expect(readErrorField(caught, 'param')).toBe('id');
      expect(readRefusalText(caught)).toBe(
        `No such subscription: '${seeded.id}'`,
      );
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[6],
    timeoutMs: CUSTOMER_SEARCH_CASE_TIMEOUT_MS,
    async run(harness) {
      const userId = `debt472_search_${randomUUID()}`;
      // Created first: a value that extends the searched one, which a whole-
      // value match must not return.
      const extended = await harness.seedCustomer(`${userId}-other`);
      const first = await harness.seedCustomer(userId);
      const second = await harness.seedCustomer(userId);

      const extendedRead = await harness.searchUntil(
        byUserId(`${userId}-other`, 10),
        1,
      );
      expect(hasExactlyIds(extendedRead, [extended.id])).toBe(true);

      const exact = await harness.searchUntil(byUserId(userId, 10), 2);
      expect(hasExactlyIds(exact, [first.id, second.id])).toBe(true);

      const upperCased = await harness.searchUntil(
        byUserId(userId.toUpperCase(), 10),
        2,
      );
      expect(hasExactlyIds(upperCased, [first.id, second.id])).toBe(true);

      const capped = await harness.searchUntil(byUserId(userId, 1), 1);
      expect(capped.data).toHaveLength(1);
      expect(
        capped.data[0]?.id === first.id || capped.data[0]?.id === second.id,
      ).toBe(true);

      // A value no Customer carries is an empty page, not an error.
      const unknown = await harness.customers.search(
        byUserId(`${userId}-unknown`, 10),
      );
      expect(unknown.data).toHaveLength(0);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[7],
    async run(harness) {
      const { paymentMethods } = harness;
      const { attach, detach } = paymentMethods;
      const paymentMethod = await harness.seedPaymentMethod();
      const owner = harness.subscriptionParams.customer;
      const other = await harness.seedCustomer(
        `debt472_payment_method_${randomUUID()}`,
      );

      const unattached = await paymentMethods.retrieve(paymentMethod.id);
      expect(unattached.customer).toBeNull();

      const attached = await attach.call(
        paymentMethods,
        paymentMethod.id,
        { customer: owner },
        { idempotencyKey: idempotencyKey('payment_method_attach') },
      );
      expect(attached.customer === owner).toBe(true);
      const retrieved = await paymentMethods.retrieve(paymentMethod.id);
      expect(retrieved.customer === owner).toBe(true);

      // Attaching again to the same customer succeeds.
      const reattached = await attach.call(paymentMethods, paymentMethod.id, {
        customer: owner,
      });
      expect(reattached.customer === owner).toBe(true);

      // Stripe refuses to move an attached PaymentMethod to another customer.
      let moved: unknown;
      try {
        await attach.call(paymentMethods, paymentMethod.id, {
          customer: other.id,
        });
      } catch (error) {
        moved = error;
      }
      expect(readErrorField(moved, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(moved, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(moved, 'statusCode')).toBe(400);
      expect(readErrorField(moved, 'code')).toBeUndefined();
      expect(readRefusalText(moved)).toBe(
        'The payment method you provided has already been attached to a customer.',
      );

      const detached = await detach.call(
        paymentMethods,
        paymentMethod.id,
        undefined,
        {
          idempotencyKey: idempotencyKey('payment_method_detach'),
        },
      );
      expect(detached.customer).toBeNull();
      const afterDetach = await paymentMethods.retrieve(paymentMethod.id);
      expect(afterDetach.customer).toBeNull();

      // A second detach has nothing to detach.
      let detachedTwice: unknown;
      try {
        await detach.call(paymentMethods, paymentMethod.id);
      } catch (error) {
        detachedTwice = error;
      }
      expect(readErrorField(detachedTwice, 'type')).toBe(
        'StripeInvalidRequestError',
      );
      expect(readErrorField(detachedTwice, 'rawType')).toBe(
        'invalid_request_error',
      );
      expect(readErrorField(detachedTwice, 'statusCode')).toBe(400);
      expect(readErrorField(detachedTwice, 'code')).toBeUndefined();
      expect(readRefusalText(detachedTwice)).toBe(
        'The payment method you provided is not attached to a customer so detachment is impossible.',
      );

      // A detached PaymentMethod is retired: it cannot be attached again.
      let retired: unknown;
      try {
        await attach.call(paymentMethods, paymentMethod.id, {
          customer: owner,
        });
      } catch (error) {
        retired = error;
      }
      expect(readErrorField(retired, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(retired, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(retired, 'statusCode')).toBe(400);
      expect(readErrorField(retired, 'code')).toBeUndefined();
      expect(readRefusalText(retired)).toBe(
        'This PaymentMethod was previously used without being attached to a Customer or was detached from a Customer, and may not be used again.',
      );
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[8],
    async run(harness) {
      const seeded = await harness.seedSubscription();
      const paymentMethod = await harness.seedPaymentMethod();
      const unattached = await harness.seedPaymentMethod();
      await harness.paymentMethods.attach(paymentMethod.id, {
        customer: seeded.customer,
      });

      // Stripe refuses a default the Subscription's customer does not hold.
      let refused: unknown;
      try {
        await harness.subscriptions.update.call(
          harness.subscriptions,
          seeded.id,
          { default_payment_method: unattached.id },
        );
      } catch (error) {
        refused = error;
      }
      expect(readErrorField(refused, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(refused, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(refused, 'statusCode')).toBe(400);
      expect(readErrorField(refused, 'param')).toBe('payment_method');
      expect(readErrorField(refused, 'code')).toBeUndefined();
      // Compared without printing the id in a failure message.
      expect(
        readRefusalText(refused) ===
          `The customer does not have a payment method with the ID ${unattached.id}. The payment method must be attached to the customer.`,
      ).toBe(true);

      const updated = (await harness.subscriptions.update.call(
        harness.subscriptions,
        seeded.id,
        { default_payment_method: paymentMethod.id },
        { idempotencyKey: idempotencyKey('subscription_default') },
      )) as { id?: string; default_payment_method?: unknown };
      expect(updated.id === seeded.id).toBe(true);
      expect(updated.default_payment_method === paymentMethod.id).toBe(true);

      const retrieved = (await harness.subscriptions.retrieve(seeded.id)) as {
        default_payment_method?: unknown;
      };
      expect(retrieved.default_payment_method === paymentMethod.id).toBe(true);

      // BUG-364: a detach leaves the PaymentMethod as the default, and an
      // empty value clears the default.
      await harness.paymentMethods.detach(paymentMethod.id);
      const detached = (await harness.subscriptions.retrieve(seeded.id)) as {
        default_payment_method?: unknown;
      };
      expect(detached.default_payment_method === paymentMethod.id).toBe(true);
      const cleared = (await harness.subscriptions.update.call(
        harness.subscriptions,
        seeded.id,
        { default_payment_method: '' },
        { idempotencyKey: idempotencyKey('subscription_default_clear') },
      )) as { default_payment_method?: unknown };
      expect(cleared.default_payment_method).toBeNull();
    },
  },
  {
    // DEBT-414 F05: the adapter finds its portal configuration among the
    // active ones and creates it under a version-scoped idempotency key. The
    // production trial features are sent, so the real half also proves Stripe
    // accepts them; a contract marker replaces the app's metadata, so the app
    // never selects a configuration this case creates.
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[9],
    async run(harness) {
      const marker = `debt414_f05_${randomUUID()}`;
      const params = {
        ...portalConfigurationParams({ profile: 'trial' }),
        metadata: { contract_marker: marker },
      };
      const options = {
        idempotencyKey: idempotencyKey('portal_configuration'),
      };

      const first = await harness.portalConfigurations.create(params, options);
      expect(first.active).toBe(true);
      expect(first.metadata?.contract_marker).toBe(marker);
      expect(first.features.payment_method_update.enabled).toBe(false);
      expect(first.features.subscription_update.enabled).toBe(false);
      const cancellation = {
        enabled: true,
        mode: 'at_period_end',
        proration_behavior: 'none',
        cancellation_reason: { enabled: true },
      };
      expect(first.features.subscription_cancel).toMatchObject(cancellation);

      const replay = await harness.portalConfigurations.create(params, options);
      expect(replay.id === first.id).toBe(true);

      let mismatch: unknown;
      try {
        await harness.portalConfigurations.create(
          {
            ...params,
            features: {
              ...params.features,
              payment_method_update: { enabled: true },
            },
          },
          options,
        );
      } catch (error) {
        mismatch = error;
      }
      expect(readErrorField(mismatch, 'rawType')).toBe('idempotency_error');
      expect(readErrorField(mismatch, 'statusCode')).toBe(400);
      expect(
        readRefusalText(mismatch)?.toLowerCase().includes('same parameters'),
      ).toBe(true);

      const listed: StripeBillingPortalConfiguration[] = [];
      let startingAfter: string | undefined;
      do {
        const page = await harness.portalConfigurations.list({
          active: true,
          limit: 100,
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        });
        listed.push(...page.data);
        startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
      } while (startingAfter);
      const found = listed.filter(
        (configuration) => configuration.metadata?.contract_marker === marker,
      );
      expect(found).toHaveLength(1);
      expect(found[0]?.features.subscription_cancel).toMatchObject(
        cancellation,
      );
      expect(found[0]?.id === first.id).toBe(true);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[10],
    // GitHub #883: the webhook reads a Customer by id to decide whether an
    // unverifiable add-card Session belongs to another environment: its
    // Customer carries another e2e_owner, or is gone.
    async run(harness) {
      const userId = `debt472_retrieve_${randomUUID()}`;
      const seeded = await harness.seedCustomer(userId);

      const retrieved = await harness.customers.retrieve(seeded.id);

      expect(retrieved.id).toBe(seeded.id);
      expect(retrieved.deleted).toBeUndefined();
      expect(retrieved.metadata?.user_id).toBe(userId);
      // DEBT-414 F19b: a trial checkout refuses a customer with a payment
      // method on file, so a read must say there is none.
      expect(retrieved.invoice_settings?.default_payment_method).toBeNull();
      expect(retrieved.default_source).toBeNull();

      // A deleted Customer is still answered by id, as deleted and without
      // its metadata; the webhook reads it as gone.
      await harness.deleteCustomer(seeded.id);
      const deleted = await harness.customers.retrieve(seeded.id);

      expect(deleted.id).toBe(seeded.id);
      expect(deleted.deleted).toBe(true);
      expect(deleted.metadata).toBeUndefined();

      // An id Stripe does not hold is refused with a 404 resource_missing,
      // which the webhook also reads as gone.
      const missingId = `cus_debt472missing${randomUUID().replaceAll('-', '')}`;
      let caught: unknown;
      try {
        await harness.customers.retrieve(missingId);
      } catch (error) {
        caught = error;
      }
      expect(readErrorField(caught, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(caught, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(caught, 'code')).toBe('resource_missing');
      expect(readErrorField(caught, 'statusCode')).toBe(404);
      expect(readErrorField(caught, 'param')).toBe('id');
      expect(readRefusalText(caught)).toBe(`No such customer: '${missingId}'`);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[11],
    // BUG-343: an expire sent under an idempotency key replays its first
    // answer to a repeat with that key. The checkout adapter sent one key
    // per Session until 2026-11-28 and now sets none of its own, because
    // Stripe replays a saved server error the same way; this case still pins
    // the client's keyed replay. Any other expire of a Session that is not
    // open is refused with
    // no error code; Stripe's message names the status (`complete` is refused
    // the same way, observed in TEST mode on 2026-10-14, but completing a
    // Session needs the hosted page, so this case pins `expired`).
    async run(harness) {
      const session = await harness.sessions.create(
        harness.subscriptionParams,
        { idempotencyKey: idempotencyKey('expire_refusal') },
      );
      const expireKey = idempotencyKey('expire');

      const expired = await harness.sessions.expire(session.id, undefined, {
        idempotencyKey: expireKey,
      });
      expect(expired.status).toBe('expired');

      const replayed = await harness.sessions.expire(session.id, undefined, {
        idempotencyKey: expireKey,
      });
      expect(replayed.id).toBe(session.id);
      expect(replayed.status).toBe('expired');

      let refused: unknown;
      try {
        await harness.sessions.expire(session.id, undefined, {
          idempotencyKey: idempotencyKey('expire_again'),
        });
      } catch (error) {
        refused = error;
      }
      expect(readErrorField(refused, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(refused, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(refused, 'statusCode')).toBe(400);
      expect(readErrorField(refused, 'code')).toBeUndefined();
      expect(readRefusalText(refused)).toBe(
        'Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of `expired`.',
      );

      const missingId = `cs_test_debt472missing${randomUUID().replaceAll('-', '')}`;
      let missing: unknown;
      try {
        await harness.sessions.expire(missingId);
      } catch (error) {
        missing = error;
      }
      expect(readErrorField(missing, 'type')).toBe('StripeInvalidRequestError');
      expect(readErrorField(missing, 'rawType')).toBe('invalid_request_error');
      expect(readErrorField(missing, 'code')).toBe('resource_missing');
      expect(readErrorField(missing, 'statusCode')).toBe(404);
      expect(readErrorField(missing, 'param')).toBe('session');
      expect(readRefusalText(missing)).toBe(
        `No such checkout session: '${missingId}'`,
      );
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[12],
    // BUG-321: when Stripe refuses a checkout as already subscribed, the app
    // records what Stripe holds through this adapter: one listing, the
    // blocking filter, a fresh retrieve of each blocking Subscription, the
    // normalizer's schema and the customer check. The fifth scenario proves
    // the listing and the retrieve apart; this one runs the adapter's own
    // code over them, so a field its schema requires and Stripe does not
    // send, or the fake does not model, fails here.
    async run(harness) {
      const seeded = await harness.seedSubscription();
      await harness.seedCanceledSubscription();
      const monthlyPriceId = harness.subscriptionParams.line_items[0].price;

      const observations = await listStripeBlockingCustomerSubscriptions({
        stripe: { subscriptions: harness.subscriptions },
        externalCustomerId: seeded.customer,
        priceIds: { monthly: monthlyPriceId, annual: UNUSED_ANNUAL_PRICE_ID },
        logger: new FakeLogger(),
      });

      // The adapter lists with `status: 'all'`, which returns the canceled
      // Subscription too (the fifth scenario); its blocking filter leaves
      // that one out.
      expect(observations).toHaveLength(1);
      const [observation] = observations;
      // Compared without printing the ids in a failure message.
      expect(observation?.externalSubscriptionId === seeded.id).toBe(true);
      expect(observation?.externalCustomerId === seeded.customer).toBe(true);
      expect(observation?.userId).toBe('debt472_contract_user');
      expect(observation?.plan).toBe('monthly');
      expect(observation?.status).toBe('active');
      expect(observation?.cancelAtPeriodEnd).toBe(false);
      // Stripe stamps a new Subscription's start and billing anchor itself,
      // so the case requires their order, not their equality. The period's
      // length pins the scale of both ends: seconds read as milliseconds
      // would make it under an hour, and one end alone, decades.
      const startedAtMs = observation?.startedAt.getTime() ?? Number.NaN;
      const periodEndMs = observation?.currentPeriodEnd.getTime() ?? Number.NaN;
      const anchorMs = observation?.billingCycleAnchor.getTime() ?? Number.NaN;
      expect(periodEndMs - startedAtMs).toBeGreaterThanOrEqual(DAY_MS);
      expect(periodEndMs - startedAtMs).toBeLessThanOrEqual(
        LONGEST_BILLING_PERIOD_MS,
      );
      expect(anchorMs).toBeGreaterThanOrEqual(startedAtMs);
      expect(anchorMs).toBeLessThan(periodEndMs);
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[13],
    // BUG-343 option 9: a checkout that fails after creating its Session
    // leaves that Session open beside an earlier one, and the retry must hand
    // back one of them and expire the other. This runs the production adapter
    // over the client under test: its open-Session listings, the renewal
    // metadata it reads from listed Sessions, its expire and its
    // subscription listings. Stripe cannot be made to refuse a read or an
    // expire on demand, so the case fails those calls itself for the one
    // request that must fail; every other call reaches the client.
    // It starts trial checkouts, since a paid checkout for the same plan
    // replays its first Session instead of adding one, and for a customer of
    // its own, since a trial needs one with no payment method on file.
    async run(harness) {
      const { id: customer } = await harness.seedCustomer(randomUUID());
      let failReadsAndExpires = false;
      const sessions: StripeClient['checkout']['sessions'] = {
        ...harness.sessions,
        retrieve: async (sessionId, params) => {
          if (failReadsAndExpires) throw new Error('Contract-injected fault');
          return harness.sessions.retrieve(sessionId, params);
        },
        expire: async (sessionId, params, options) => {
          if (failReadsAndExpires) throw new Error('Contract-injected fault');
          return harness.sessions.expire(sessionId, params, options);
        },
      };
      const input = {
        userId: randomUUID(),
        externalCustomerId: customer,
        ...createTestRenewalTerms('monthly', true),
        trialEndsAt: quoteTrialEnd(new Date()),
        successUrl: harness.subscriptionParams.success_url,
        cancelUrl: harness.subscriptionParams.cancel_url,
      };
      const startTrialCheckout = () =>
        createStripeCheckoutSession({
          stripe: {
            checkout: { sessions },
            customers: harness.customers,
            subscriptions: harness.subscriptions,
          },
          input,
          priceIds: {
            monthly: harness.subscriptionParams.line_items[0].price,
            annual: UNUSED_ANNUAL_PRICE_ID,
          },
          logger: new FakeLogger(),
          operationalAlerts: new FakeOperationalAlerts(),
        });
      const listOpenSessions = async () => {
        const listed = await harness.sessions.list({
          customer,
          status: 'open',
          limit: OPEN_SESSION_LISTING_LIMIT,
        });
        return listed.data;
      };

      await startTrialCheckout();
      // The second Session must be the newer by Stripe's whole-second clock.
      await harness.advanceCreationTime();

      // The second request can neither read nor expire the first Session. It
      // creates its own under a recovery key, then fails to expire the first.
      failReadsAndExpires = true;
      let refused: unknown;
      try {
        await startTrialCheckout();
      } catch (error) {
        refused = error;
      }
      failReadsAndExpires = false;
      expect(readErrorField(refused, 'code')).toBe('STRIPE_ERROR');
      const leftOpen = await listOpenSessions();
      expect(leftOpen).toHaveLength(2);

      const retried = await startTrialCheckout();

      // The retry hands back the newer Session, which the listing puts first,
      // and expires the earlier one. Compared without printing ids or URLs.
      const stillOpen = await listOpenSessions();
      expect(stillOpen).toHaveLength(1);
      expect(stillOpen[0]?.id === leftOpen[0]?.id).toBe(true);
      expect(stillOpen[0]?.url === retried.url).toBe(true);
    },
  },
  {
    // BUG-385: the app's subscription Sessions name only cards. The control
    // Session names none and must offer more than cards; otherwise the case
    // could not tell an allow-list that works from an account that enables
    // only cards. The trial shape is the app's trial-start Session's, which
    // collects a payment method only if one is required.
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[14],
    async run(harness) {
      const control = await harness.sessions.create(
        harness.subscriptionParams,
        { idempotencyKey: idempotencyKey('cards_only_control') },
      );
      const trial = await harness.sessions.create(
        {
          ...harness.subscriptionParams,
          allowed_payment_method_types: ['card'],
          payment_method_collection: 'if_required',
          subscription_data: {
            trial_end: stripeSeconds(quoteTrialEnd(new Date())),
            trial_settings: {
              end_behavior: { missing_payment_method: 'cancel' },
            },
          },
        },
        { idempotencyKey: idempotencyKey('cards_only_trial') },
      );
      await harness.advanceCreationTime();
      const paid = await harness.sessions.create(
        {
          ...harness.subscriptionParams,
          allowed_payment_method_types: ['card'],
        },
        { idempotencyKey: idempotencyKey('cards_only_paid') },
      );
      const retrievedPaid = await harness.sessions.retrieve(paid.id);
      const retrievedTrial = await harness.sessions.retrieve(trial.id);
      const listed = await harness.sessions.list({
        customer: harness.subscriptionParams.customer,
        limit: 1,
      });
      for (const session of [control, trial, paid]) {
        await harness.sessions.expire(session.id);
      }

      expect(control.payment_method_types).toContain('card');
      expect(control.payment_method_types?.length).toBeGreaterThan(1);
      expect(paid.payment_method_types).toEqual(['card']);
      expect(retrievedPaid.payment_method_types).toEqual(['card']);
      expect(trial.payment_method_types).toEqual(['card']);
      expect(retrievedTrial.payment_method_types).toEqual(['card']);
      expect(listed.data[0]?.id === paid.id).toBe(true);
      expect(listed.data[0]?.payment_method_types).toEqual(['card']);
    },
  },
  {
    // BUG-385: the paid portal names the app's card-only payment-method
    // configuration. One created with the adapter's parameters must offer
    // cards and card wallets only, be found among the active ones, leave
    // that listing once deactivated, and be accepted and read back by a paid
    // portal configuration.
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[15],
    async run(harness) {
      const name = `bug385_contract_cards_only_${randomUUID()}`;
      const params = { ...CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS, name };
      const options = {
        idempotencyKey: idempotencyKey('payment_method_configuration'),
      };
      const listActiveNamed = async () => {
        const listed: StripePaymentMethodConfiguration[] = [];
        let startingAfter: string | undefined;
        do {
          const page = await harness.paymentMethodConfigurations.list({
            active: true,
            limit: 100,
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          });
          listed.push(...page.data);
          startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
        } while (startingAfter);
        return listed.filter((configuration) => configuration.name === name);
      };

      const first = await harness.paymentMethodConfigurations.create(
        params,
        options,
      );
      const replay = await harness.paymentMethodConfigurations.create(
        params,
        options,
      );
      const found = await listActiveNamed();
      const portal = await harness.portalConfigurations.create(
        {
          ...portalConfigurationParams({
            profile: 'paid',
            paymentMethodConfigurationId: first.id,
          }),
          metadata: { contract_marker: name },
        },
        { idempotencyKey: idempotencyKey('paid_portal_configuration') },
      );
      await harness.deactivatePaymentMethodConfiguration(first.id);
      const foundAfterDeactivation = await listActiveNamed();

      expect(first.active).toBe(true);
      expect([...paymentMethodsOn(first)].sort()).toEqual([
        'apple_pay',
        'card',
        'google_pay',
      ]);
      expect(replay.id === first.id).toBe(true);
      expect(found).toHaveLength(1);
      expect(found[0]?.id === first.id).toBe(true);
      expect(portal.features.payment_method_update.enabled).toBe(true);
      expect(
        portal.features.payment_method_update.payment_method_configuration ===
          first.id,
      ).toBe(true);
      expect(foundAfterDeactivation).toEqual([]);
    },
  },
  {
    // BUG-385's invoice step runs against each half, and the reads go
    // through the adapter's own parser.
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[16],
    async run(harness) {
      const seeded = await harness.seedSubscription();
      const expand = [...SUBSCRIPTION_INVOICE_EXPAND];
      const before = readSubscriptionInvoicePaymentMethods(
        await harness.subscriptions.retrieve(seeded.id, { expand }),
      );
      const paymentMethod = await harness.seedPaymentMethod();
      await harness.paymentMethods.attach(paymentMethod.id, {
        customer: seeded.customer,
      });
      await harness.subscriptions.update.call(
        harness.subscriptions,
        seeded.id,
        { default_payment_method: paymentMethod.id },
      );
      const logger = new FakeLogger();
      await restrictSubscriptionInvoicesToCards({
        stripe: { subscriptions: harness.subscriptions },
        externalSubscriptionId: seeded.id,
        logger,
      });
      const after = readSubscriptionInvoicePaymentMethods(
        await harness.subscriptions.retrieve(seeded.id, { expand }),
      );

      // Made without a list, a Subscription reads null, and Stripe takes its
      // invoices' methods from the Dashboard; the customer's invoice default
      // is the card the harness attached.
      expect(before).toEqual({
        status: 'active',
        paymentMethodTypes: null,
        subscriptionDefaultType: null,
        customerInvoiceDefaultType: 'card',
      });
      expect(logger.errorCalls).toEqual([]);
      expect(after).toEqual({
        status: 'active',
        paymentMethodTypes: ['card'],
        subscriptionDefaultType: 'card',
        customerInvoiceDefaultType: 'card',
      });
      // A trial checkout refuses this customer: a read by id names the
      // default Stripe would charge (DEBT-414 F19b).
      const customer = await harness.customers.retrieve(seeded.customer);
      expect(typeof customer.invoice_settings?.default_payment_method).toBe(
        'string',
      );
    },
  },
  {
    name: STRIPE_CHECKOUT_CLIENT_CONTRACT_CASE_TITLES[17],
    async run(harness) {
      // Two active subscriptions on one customer. The second one has no
      // user_id, so a customer listing cannot stand in for reading the first.
      const target = await harness.seedSubscription();
      const missing = await harness.seedSubscription({ omitUserId: true });
      const logger = new FakeLogger();
      const options = {
        priceIds: {
          monthly: harness.subscriptionParams.line_items[0].price,
          annual: UNUSED_ANNUAL_PRICE_ID,
        },
        logger,
        webhookE2EOwner: CONTRACT_OWNER,
      };
      const gateway = createGateway(harness.gatewayClient, options);
      const read = async () => {
        const { subscriptions } = harness.gatewayClient;
        const retrieve = vi.spyOn(subscriptions, 'retrieve');
        const list = vi.spyOn(subscriptions, 'list');
        try {
          const result = await gateway.readSubscription({
            externalSubscriptionId: target.id,
          });
          // A transient failure may retry, but only this ID may be read.
          expect(retrieve).toHaveResolvedTimes(1);
          expect(retrieve.mock.calls.every(([id]) => id === target.id)).toBe(
            true,
          );
          expect(list.mock.calls).toHaveLength(0);
          return result;
        } finally {
          retrieve.mockRestore();
          list.mockRestore();
        }
      };
      const live = stripeSubscriptionSchema.parse(
        await harness.subscriptions.retrieve(target.id),
      );
      const [item] = live.items.data;
      assert.isDefined(item);
      const end = item.current_period_end;
      const initial = await read();
      // Keep provider IDs out of failure reports.
      expect(initial.externalSubscriptionId === target.id).toBe(true);
      expect(initial.externalCustomerId === target.customer).toBe(true);
      expect(initial.userId).toBe('debt472_contract_user');
      expect(initial.status).toBe('active');
      expect(initial.plan).toBe('monthly');
      expect(stripeSeconds(initial.currentPeriodEnd)).toBe(end);
      expect(initial.cancelAtPeriodEnd).toBe(false);

      await harness.scheduleCancellation(target.id, 'period_end');
      expect((await read()).cancelAtPeriodEnd).toBe(true);
      await harness.scheduleCancellation(target.id, end + 1);
      expect((await read()).cancelAtPeriodEnd).toBe(false);
      await harness.scheduleCancellation(target.id, end);
      expect((await read()).cancelAtPeriodEnd).toBe(true);

      await expect(
        gateway.readSubscription({ externalSubscriptionId: missing.id }),
      ).rejects.toMatchObject({
        code: 'STRIPE_ERROR',
        message: 'Stripe subscription metadata.user_id is required',
      });
      expect(logger.errorCalls).toHaveLength(1);
      const [error] = logger.errorCalls;
      assert.isDefined(error);
      const { context } = error;
      expect(context.eventId).toBe('billing_portal_review');
      expect(context.type).toBe('subscriptions.retrieve');
      expect(context.stripeSubscriptionId === missing.id).toBe(true);

      const otherOwner = createGateway(harness.gatewayClient, {
        ...options,
        webhookE2EOwner: 'other-owner',
      });
      await expect(
        otherOwner.readSubscription({ externalSubscriptionId: target.id }),
      ).rejects.toMatchObject({
        code: 'STRIPE_ERROR',
        message:
          'Stripe subscription metadata.e2e_owner does not match this webhook owner',
      });
    },
  },
];

export function runStripeCheckoutClientContract(
  adapterName: string,
  createHarness: () => Promise<StripeCheckoutClientContractHarness>,
  suite: ContractSuite = describe,
  contractCase: ContractCase = it,
): void {
  suite(`${adapterName} Stripe Checkout client contract`, () => {
    for (const scenario of stripeCheckoutClientContractScenarios) {
      contractCase(
        scenario.name,
        async () => {
          const harness = await createHarness();
          try {
            await scenario.run(harness);
          } finally {
            await harness.cleanup();
          }
        },
        scenario.timeoutMs,
      );
    }
  });
}
