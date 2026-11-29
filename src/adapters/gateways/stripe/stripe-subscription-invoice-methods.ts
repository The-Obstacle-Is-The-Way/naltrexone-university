import { z } from 'zod';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type {
  CheckoutPaymentMethodType,
  StripeSubscriptionsClient,
} from '@/src/adapters/shared/stripe-types';
import { ApplicationError } from '@/src/application/errors';
import type { Logger } from '@/src/application/ports/logger';
import type { StripeCallBudget } from './stripe-call-budget';
import { isLastingStripeRefusal } from './stripe-errors';
import { callStripeWithRetry } from './stripe-retry';
import { FINAL_STRIPE_SUBSCRIPTION_STATUSES } from './stripe-subscription-status';

// BUG-385: Stripe pays a Subscription's invoices, on its hosted invoice page
// and in recovery flows, from the Subscription's own payment_settings list
// ahead of the Dashboard's invoice default configuration. The app sets that
// list to cards, as Checkout's allow-list does, unless the Subscription's
// default payment method or its customer's invoice default is not a card:
// Stripe says a payment from a default left out of the list fails
// (/invoicing/payment-methods), so that Subscription stays on the Dashboard
// configuration.
export const SUBSCRIPTION_INVOICE_EXPAND: readonly string[] = [
  'default_payment_method',
  'customer.invoice_settings.default_payment_method',
];
const CARD_ONLY_INVOICE_PAYMENT_METHOD_TYPES: readonly CheckoutPaymentMethodType[] =
  ['card'];
const CARD_PAYMENT_METHOD_TYPE = 'card';
// Stripe refuses an update in these statuses. An incomplete Checkout
// subscription becomes updatable once its first payment settles, and the
// event that follows sets the list.
const UNUPDATABLE_STATUSES: ReadonlySet<string> = new Set([
  ...FINAL_STRIPE_SUBSCRIPTION_STATUSES,
  'incomplete',
]);
const UNREADABLE_MESSAGE =
  'Stripe returned an unreadable Subscription for its invoice payment methods';
const GAVE_UP_MESSAGE =
  "Could not set a subscription's invoice payment methods to cards; its invoices follow the Dashboard";
const LEFT_TO_DASHBOARD_MESSAGE =
  "Left a subscription's invoice payment methods to the Dashboard: a default payment method is not a card";

const expandedPaymentMethodSchema = z
  .object({ type: z.string().min(1) })
  .nullable();

const subscriptionInvoiceSchema = z.object({
  status: z.string().min(1),
  // Nullable in Stripe's reference; null, like a null list, means no list.
  payment_settings: z
    .object({ payment_method_types: z.array(z.string()).nullable() })
    .nullable(),
  default_payment_method: expandedPaymentMethodSchema,
  customer: z.union([
    z.object({ deleted: z.literal(true) }),
    z.object({
      invoice_settings: z.object({
        default_payment_method: expandedPaymentMethodSchema,
      }),
    }),
  ]),
});

export type SubscriptionInvoicePaymentMethods = {
  status: string;
  paymentMethodTypes: string[] | null;
  subscriptionDefaultType: string | null;
  customerInvoiceDefaultType: string | null;
};

function parseSubscriptionInvoicePaymentMethods(
  subscription: unknown,
): SubscriptionInvoicePaymentMethods | null {
  const parsed = subscriptionInvoiceSchema.safeParse(subscription);
  if (!parsed.success) return null;
  const { status, payment_settings, default_payment_method, customer } =
    parsed.data;
  return {
    status,
    paymentMethodTypes: payment_settings?.payment_method_types ?? null,
    subscriptionDefaultType: default_payment_method?.type ?? null,
    customerInvoiceDefaultType:
      'invoice_settings' in customer
        ? (customer.invoice_settings.default_payment_method?.type ?? null)
        : null,
  };
}

// Reads a Subscription retrieved with SUBSCRIPTION_INVOICE_EXPAND.
export function readSubscriptionInvoicePaymentMethods(
  subscription: unknown,
): SubscriptionInvoicePaymentMethods {
  const read = parseSubscriptionInvoicePaymentMethods(subscription);
  if (!read) throw new ApplicationError('STRIPE_ERROR', UNREADABLE_MESSAGE);
  return read;
}

function readsOnlyCards(types: readonly string[] | null): boolean {
  return (
    types !== null &&
    types.length === CARD_ONLY_INVOICE_PAYMENT_METHOD_TYPES.length &&
    CARD_ONLY_INVOICE_PAYMENT_METHOD_TYPES.every((type) => types.includes(type))
  );
}

function isOtherThanCard(type: string | null): boolean {
  return type !== null && type !== CARD_PAYMENT_METHOD_TYPE;
}

// Sets a Subscription's invoice payment methods to cards. It reads the
// Subscription first, so a repeat, including the webhook the update itself
// fires, changes nothing. A lasting refusal, or an answer it cannot read,
// would fail every later try too: it is logged and the Subscription keeps
// the Dashboard's methods. Anything else fails, so the caller can try again.
export async function restrictSubscriptionInvoicesToCards({
  stripe,
  externalSubscriptionId,
  logger,
  budget,
}: {
  stripe: StripeSubscriptionsClient;
  externalSubscriptionId: string;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<void> {
  const { subscriptions } = stripe;
  try {
    const retrieved = await callStripeWithRetry({
      operation: 'subscriptions.retrieve_invoice_payment_methods',
      fn: () =>
        subscriptions.retrieve(externalSubscriptionId, {
          expand: [...SUBSCRIPTION_INVOICE_EXPAND],
        }),
      logger,
      budget,
    });
    const read = parseSubscriptionInvoicePaymentMethods(retrieved);
    if (!read) {
      logger.error(
        { externalSubscriptionId, reason: 'unreadable' },
        GAVE_UP_MESSAGE,
      );
      return;
    }
    // A deleted customer's subscriptions are canceled with it.
    if (
      UNUPDATABLE_STATUSES.has(read.status) ||
      readsOnlyCards(read.paymentMethodTypes)
    ) {
      return;
    }
    if (
      isOtherThanCard(read.subscriptionDefaultType) ||
      isOtherThanCard(read.customerInvoiceDefaultType)
    ) {
      logger.info(
        {
          externalSubscriptionId,
          subscriptionDefaultType: read.subscriptionDefaultType,
          customerInvoiceDefaultType: read.customerInvoiceDefaultType,
        },
        LEFT_TO_DASHBOARD_MESSAGE,
      );
      return;
    }
    // No idempotency key of the adapter's own: the update sets a fixed value,
    // and a key fixed per Subscription would replay a saved failure.
    await callStripeWithRetry({
      operation: 'subscriptions.set_card_only_invoice_payment_methods',
      fn: () =>
        subscriptions.update(externalSubscriptionId, {
          payment_settings: {
            payment_method_types: [...CARD_ONLY_INVOICE_PAYMENT_METHOD_TYPES],
          },
        }),
      logger,
      budget,
    });
  } catch (error) {
    if (!isLastingStripeRefusal(error)) throw error;
    logger.error(
      { externalSubscriptionId, cause: projectSafeErrorDiagnostics(error) },
      GAVE_UP_MESSAGE,
    );
  }
}
