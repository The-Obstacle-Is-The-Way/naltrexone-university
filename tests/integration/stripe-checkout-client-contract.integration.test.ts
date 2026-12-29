import Stripe from 'stripe';
import { describe } from 'vitest';
import { STRIPE_API_VERSION } from '@/lib/stripe-api-version';
import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import {
  STRIPE_TEST_MAX_NETWORK_RETRIES,
  STRIPE_TEST_REQUEST_TIMEOUT_MS,
} from '@/tests/e2e/helpers/stripe-test-client';
import {
  CONTRACT_OWNER,
  runStripeCheckoutClientContract,
} from '@/tests/shared/stripe-checkout-client-contract';
import { resolveStripeProviderGate } from '@/tests/shared/stripe-provider-gate';

const providerGate = resolveStripeProviderGate(process.env, {
  flag: 'RUN_STRIPE_CHECKOUT_CLIENT_CONTRACT',
  priceKeys: [
    'STRIPE_CHECKOUT_CONTRACT_PRICE_ID',
    'NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY',
  ],
});
const describeStripeContract =
  providerGate.mode === 'skip' ? describe.skip : describe;

function requireProviderRun() {
  if (providerGate.mode === 'skip') {
    throw new Error(
      `Stripe Checkout client contract skipped: ${providerGate.reason}`,
    );
  }
  return providerGate;
}

function getStripe(): Stripe {
  const { stripeSecretKey } = requireProviderRun();

  // Bound the provider call so one hung request cannot outrun the per-case
  // budget this contract advertises; stripe-node otherwise defaults to an
  // 80-second timeout with automatic retries.
  return new Stripe(stripeSecretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: STRIPE_TEST_MAX_NETWORK_RETRIES,
    timeout: STRIPE_TEST_REQUEST_TIMEOUT_MS,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Stripe normally indexes a new Customer for Search in under a minute; TEST
// probes on 2026-09-25 saw 10-29 seconds. One bound covers all of a case's
// Search reads, so the case's budget covers the whole wait.
const CUSTOMER_SEARCH_VISIBILITY_BOUND_MS = 60_000;
const CUSTOMER_SEARCH_POLL_INTERVAL_MS = 1_000;

// Stripe delivers these Subscriptions' events to the shared TEST webhook,
// which serves the dev preview. That webhook skips another E2E owner's
// Subscription events, so these carry their own owner. Without it, each event
// reached the database with a user_id no row can have and failed, and Stripe
// retried it for days.
const CONTRACT_SUBSCRIPTION_METADATA = {
  user_id: 'debt472_contract_user',
  e2e_owner: CONTRACT_OWNER,
};

runStripeCheckoutClientContract(
  `real Stripe TEST mode${providerGate.mode === 'skip' ? ` (skipped: ${providerGate.reason})` : ''}`,
  async () => {
    const stripe = getStripe();
    const { stripePriceId } = requireProviderRun();
    const customer = await stripe.customers.create({
      metadata: { test_contract: 'debt_472_checkout_client' },
    });
    const createdSessionIds = new Set<string>();
    const createdSubscriptionIds = new Set<string>();
    const createdCustomerIds = new Set<string>();
    let searchDeadline: number | undefined;
    let defaultPaymentMethodReady = false;
    const ensureDefaultPaymentMethod = async () => {
      if (defaultPaymentMethodReady) return;
      const paymentMethod = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: customer.id,
      });
      await stripe.customers.update(customer.id, {
        invoice_settings: { default_payment_method: paymentMethod.id },
      });
      defaultPaymentMethodReady = true;
    };

    const sessions = {
      create: async (params, options) => {
        const session = await stripe.checkout.sessions.create(params, options);
        createdSessionIds.add(session.id);
        return session;
      },
      list: (params) => stripe.checkout.sessions.list(params),
      retrieve: (sessionId, params) =>
        stripe.checkout.sessions.retrieve(sessionId, params),
      expire: (sessionId, params, options) =>
        stripe.checkout.sessions.expire(sessionId, params, options),
    } satisfies StripeClient['checkout']['sessions'];

    const subscriptions = {
      retrieve: (subscriptionId, params, options) =>
        stripe.subscriptions.retrieve(subscriptionId, params, options),
      list: (params, options) => stripe.subscriptions.list(params, options),
      // A canceled Subscription is untracked at once: cleanup's own cancel
      // would otherwise get Stripe's 404 for an already-canceled one.
      cancel: async (subscriptionId, params, options) => {
        const canceled = await stripe.subscriptions.cancel(
          subscriptionId,
          params,
          options,
        );
        createdSubscriptionIds.delete(subscriptionId);
        return canceled;
      },
      update: (subscriptionId, params, options) =>
        stripe.subscriptions.update(subscriptionId, params, options),
    } satisfies NonNullable<StripeClient['subscriptions']>;

    // Attached PaymentMethods go with the Customer that cleanup deletes.
    const paymentMethods = {
      retrieve: (paymentMethodId) =>
        stripe.paymentMethods.retrieve(paymentMethodId),
      attach: (paymentMethodId, params, options) =>
        stripe.paymentMethods.attach(paymentMethodId, params, options),
      detach: (paymentMethodId, params, options) =>
        stripe.paymentMethods.detach(paymentMethodId, params, options),
    } satisfies Required<NonNullable<StripeClient['paymentMethods']>>;

    const customers = {
      search: (params, options) => stripe.customers.search(params, options),
      retrieve: (customerId) => stripe.customers.retrieve(customerId),
    } satisfies Required<
      Pick<StripeClient['customers'], 'search' | 'retrieve'>
    >;

    // Stripe cannot delete a portal configuration; cleanup deactivates each
    // one this case created.
    const createdPortalConfigurationIds = new Set<string>();
    const portalConfigurations = {
      list: (params) => stripe.billingPortal.configurations.list(params),
      create: async (params, options) => {
        const configuration = await stripe.billingPortal.configurations.create(
          params,
          options,
        );
        createdPortalConfigurationIds.add(configuration.id);
        return configuration;
      },
    } satisfies StripeClient['billingPortal']['configurations'];

    // Stripe cannot delete a payment-method configuration either; cleanup
    // deactivates each one this case created.
    const createdPaymentMethodConfigurationIds = new Set<string>();
    const paymentMethodConfigurations = {
      list: (params) => stripe.paymentMethodConfigurations.list(params),
      create: async (params, options) => {
        const configuration = await stripe.paymentMethodConfigurations.create(
          params,
          options,
        );
        createdPaymentMethodConfigurationIds.add(configuration.id);
        return configuration;
      },
    } satisfies StripeClient['paymentMethodConfigurations'];

    return {
      gatewayClient: stripe,
      sessions,
      subscriptions,
      customers,
      paymentMethods,
      portalConfigurations,
      paymentMethodConfigurations,
      deactivatePaymentMethodConfiguration: async (id) => {
        await stripe.paymentMethodConfigurations.update(id, { active: false });
      },
      seedPaymentMethod: async () => {
        const paymentMethod = await stripe.paymentMethods.create({
          type: 'card',
          card: { token: 'tok_visa' },
        });
        return { id: paymentMethod.id };
      },
      seedCustomer: async (userId) => {
        const seeded = await stripe.customers.create({
          metadata: {
            test_contract: 'debt_472_checkout_client',
            user_id: userId,
          },
        });
        createdCustomerIds.add(seeded.id);
        return { id: seeded.id };
      },
      deleteCustomer: async (customerId) => {
        await stripe.customers.del(customerId);
        // Deleted here, so cleanup must not delete it again.
        createdCustomerIds.delete(customerId);
      },
      searchUntil: async (params, minimum) => {
        searchDeadline ??= Date.now() + CUSTOMER_SEARCH_VISIBILITY_BOUND_MS;
        for (;;) {
          const result = await stripe.customers.search(params);
          if (result.data.length >= minimum) return result;
          if (Date.now() >= searchDeadline) {
            throw new Error(
              `Stripe Search returned ${result.data.length} of ${minimum} Customers within ${CUSTOMER_SEARCH_VISIBILITY_BOUND_MS / 1_000} seconds of the case's first Search`,
            );
          }
          await sleep(CUSTOMER_SEARCH_POLL_INTERVAL_MS);
        }
      },
      seedSubscription: async (options) => {
        await ensureDefaultPaymentMethod();
        const subscription = await stripe.subscriptions.create({
          customer: customer.id,
          items: [{ price: stripePriceId }],
          metadata: options?.omitUserId
            ? { e2e_owner: CONTRACT_OWNER }
            : CONTRACT_SUBSCRIPTION_METADATA,
        });
        createdSubscriptionIds.add(subscription.id);
        return { id: subscription.id, customer: customer.id };
      },
      scheduleCancellation: async (id, when) => {
        if (!createdSubscriptionIds.has(id))
          throw new Error('Expected a seeded subscription');
        await stripe.subscriptions.update(id, {
          ...(when === 'period_end'
            ? { cancel_at_period_end: true }
            : { cancel_at: when }),
          proration_behavior: 'none',
        });
      },
      seedCanceledSubscription: async () => {
        await ensureDefaultPaymentMethod();
        const subscription = await stripe.subscriptions.create({
          customer: customer.id,
          items: [{ price: stripePriceId }],
          metadata: CONTRACT_SUBSCRIPTION_METADATA,
        });
        // Tracked until the cancel succeeds, so cleanup can still cancel it
        // if this call fails.
        createdSubscriptionIds.add(subscription.id);
        await stripe.subscriptions.cancel(subscription.id);
        createdSubscriptionIds.delete(subscription.id);
        return { id: subscription.id, customer: customer.id };
      },
      subscriptionParams: {
        mode: 'subscription',
        customer: customer.id,
        line_items: [{ price: stripePriceId, quantity: 1 }],
        success_url: 'https://app.example.com/success',
        cancel_url: 'https://app.example.com/cancel',
      },
      // Stripe timestamps Sessions in whole seconds. Advancing by more than one
      // second makes the reverse-chronology assertion independent of ID tie order.
      advanceCreationTime: () => sleep(1_100),
      cleanup: async () => {
        const cleanupErrors: Error[] = [];
        for (const sessionId of createdSessionIds) {
          try {
            const session = await stripe.checkout.sessions.retrieve(sessionId);
            if (session.status === 'open') {
              await stripe.checkout.sessions.expire(sessionId);
            }
          } catch (error) {
            cleanupErrors.push(
              new Error('Failed to clean up a Stripe contract Session', {
                cause: error,
              }),
            );
          }
        }

        for (const subscriptionId of createdSubscriptionIds) {
          try {
            await stripe.subscriptions.cancel(subscriptionId);
          } catch (error) {
            cleanupErrors.push(
              new Error('Failed to clean up a Stripe contract Subscription', {
                cause: error,
              }),
            );
          }
        }

        for (const configurationId of createdPortalConfigurationIds) {
          try {
            await stripe.billingPortal.configurations.update(configurationId, {
              active: false,
            });
          } catch (error) {
            cleanupErrors.push(
              new Error(
                'Failed to clean up a Stripe contract portal configuration',
                { cause: error },
              ),
            );
          }
        }

        for (const configurationId of createdPaymentMethodConfigurationIds) {
          try {
            await stripe.paymentMethodConfigurations.update(configurationId, {
              active: false,
            });
          } catch (error) {
            cleanupErrors.push(
              new Error(
                'Failed to clean up a Stripe contract payment-method configuration',
                { cause: error },
              ),
            );
          }
        }

        for (const customerId of createdCustomerIds) {
          try {
            await stripe.customers.del(customerId);
          } catch (error) {
            cleanupErrors.push(
              new Error(
                'Failed to clean up a Stripe contract Search Customer',
                {
                  cause: error,
                },
              ),
            );
          }
        }

        try {
          await stripe.customers.del(customer.id);
        } catch (error) {
          cleanupErrors.push(
            new Error('Failed to clean up a Stripe contract Customer', {
              cause: error,
            }),
          );
        }

        if (cleanupErrors.length > 0) {
          throw new AggregateError(
            cleanupErrors,
            'Stripe Checkout client contract cleanup failed',
          );
        }
      },
    };
  },
  describeStripeContract,
);
