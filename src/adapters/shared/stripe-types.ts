export type StripeRequestOptions = {
  idempotencyKey?: string;
  /** Milliseconds before the SDK abandons one try of the request. */
  timeout?: number;
  /** How many more tries the SDK makes after a failed connection. */
  maxNetworkRetries?: number;
};

export type CustomerCreateParams = {
  email?: string;
  metadata?: Record<string, string>;
};

export type StripeCustomer = { id?: string };

export type CustomerSearchParams = {
  query: string;
  limit?: number;
};

export type StripeCustomerSearchResult = { data: StripeCustomer[] };

// A Customer read by id. Stripe answers a deleted Customer with
// `deleted: true` and no metadata; a live one has `deleted` absent.
export type StripeRetrievedCustomer = {
  id: string;
  deleted?: unknown;
  metadata?: Record<string, string>;
  // The payment methods Stripe charges for a Subscription that names none.
  invoice_settings?: {
    default_payment_method?: string | { id: string } | null;
  } | null;
  default_source?: string | { id: string } | null;
};

// The only payment method type the app asks Stripe to offer (BUG-310,
// BUG-385). Card wallets such as Apple Pay ride on `card`.
export type CheckoutPaymentMethodType = 'card';

type CheckoutSessionCreateParamsBase = {
  success_url: string;
  cancel_url: string;
  client_reference_id?: string;
  metadata?: Record<string, string>;
  consent_collection?: {
    terms_of_service: 'required';
  };
  // Endive's filter on the methods the account enables in Stripe's
  // payment-method settings: a type outside it is never offered.
  allowed_payment_method_types?: CheckoutPaymentMethodType[];
};

export type CheckoutSessionCreateParams =
  | (CheckoutSessionCreateParamsBase & {
      mode: 'subscription' | 'payment';
      customer: string;
      line_items: Array<{ price: string; quantity: number }>;
      allow_promotion_codes?: boolean;
      billing_address_collection?: 'auto' | 'required';
      payment_method_collection?: 'always' | 'if_required';
      subscription_data?: {
        metadata?: Record<string, string>;
        // The exact instant the trial ends, in Unix seconds.
        trial_end?: number;
        trial_settings?: {
          end_behavior: {
            missing_payment_method: 'cancel' | 'pause' | 'create_invoice';
          };
        };
      };
    })
  | (CheckoutSessionCreateParamsBase & {
      mode: 'setup';
      currency: string;
      // Prefills the email field; a setup Session names no customer.
      customer_email?: string;
    });

export type StripeCheckoutSessionStatus = 'open' | 'complete' | 'expired';
type StripeOtherString = string & Record<never, never>;
export type StripeCheckoutSessionResponseStatus =
  StripeCheckoutSessionStatus | StripeOtherString;
export type StripeCheckoutSessionPaymentMethodCollection =
  'always' | 'if_required' | StripeOtherString;
export type StripeCheckoutSessionMode =
  'subscription' | 'payment' | 'setup' | StripeOtherString;

export type StripeCheckoutSession = {
  id: string;
  url: string | null;
  created?: number | undefined;
  status?: StripeCheckoutSessionResponseStatus | null | undefined;
  expires_at?: number | undefined;
  metadata?: Record<string, string> | null;
  payment_method_collection?: StripeCheckoutSessionPaymentMethodCollection | null;
  mode?: StripeCheckoutSessionMode;
  setup_intent?: string | { id: string } | null;
  // A completed subscription-mode Session names the Subscription it created.
  subscription?: string | { id: string } | null;
  consent?: { terms_of_service?: 'accepted' | 'required' | null } | null;
  // The methods Stripe offers on this Session.
  payment_method_types?: string[];
};

export type StripeSetupIntent = {
  id: string;
  status?: string;
  // An object, with its type, when retrieved with `expand: ['payment_method']`.
  payment_method?: string | { id: string; type?: string } | null;
};

// The two Subscription updates the app makes: the trial's default card
// (BUG-364), and card-only invoice payment methods (BUG-385).
export type SubscriptionUpdateParams =
  | { default_payment_method: string }
  | {
      payment_settings: {
        payment_method_types: CheckoutPaymentMethodType[];
      };
    };

export type StripePaymentMethod = {
  id: string;
  customer?: string | { id: string } | null;
};

export type StripeCheckoutSessionListParams = {
  customer: string;
  status?: StripeCheckoutSessionStatus;
  limit: number;
  starting_after?: string;
};

export type StripeCheckoutSessionList = {
  data: StripeCheckoutSession[];
  has_more?: boolean;
};

export type StripeCheckoutSessionLineItem = {
  price?: { id?: string } | null;
};

export type StripeCheckoutSessionRetrieved = StripeCheckoutSession & {
  line_items?: { data?: StripeCheckoutSessionLineItem[] };
};

export type BillingPortalSessionCreateParams = {
  flow_data?: {
    type: 'subscription_cancel';
    subscription_cancel: { subscription: string };
  };
  customer: string;
  return_url: string;
  configuration?: string;
};

export type StripeBillingPortalSession = { url: string | null };

// The portal features this app sets explicitly (DEBT-414 F05). Stripe keeps
// separate configurations per mode; the adapter owns the ones it uses.
export type BillingPortalConfigurationCreateParams = {
  features: {
    customer_update: {
      enabled: boolean;
      allowed_updates: Array<'address' | 'email' | 'name' | 'phone'>;
    };
    invoice_history: { enabled: boolean };
    // BUG-385: the paid profile names the app's card-only payment-method
    // configuration; without one Stripe uses the account's default.
    payment_method_update: {
      enabled: boolean;
      payment_method_configuration?: string;
    };
    subscription_cancel: {
      enabled: boolean;
      mode: 'at_period_end';
      proration_behavior: 'none';
      cancellation_reason: {
        enabled: boolean;
        options: Array<
          'other' | 'switched_service' | 'too_expensive' | 'unused'
        >;
      };
    };
    subscription_update: { enabled: boolean };
  };
  metadata: Record<string, string>;
};

export type StripeBillingPortalConfiguration = {
  id: string;
  active: boolean;
  created: number;
  metadata: Record<string, string> | null;
  features: {
    payment_method_update: {
      enabled: boolean;
      payment_method_configuration?: string | null;
    };
    subscription_cancel: {
      enabled: boolean;
      mode: string;
      proration_behavior: string;
      cancellation_reason: { enabled: boolean };
    };
    subscription_update: { enabled: boolean };
  };
};

export type BillingPortalConfigurationListParams = {
  active: true;
  limit: number;
  starting_after?: string;
};

export type StripeBillingPortalConfigurationList = {
  data: StripeBillingPortalConfiguration[];
  has_more: boolean;
};

// A payment-method configuration as the portal adapter reads it (BUG-385).
// Stripe gives each method its own top-level field; the adapter scans every
// field with a display preference, so a method Stripe adds later is seen.
export type StripePaymentMethodSetting = {
  display_preference: { value: string };
};

export type StripePaymentMethodConfiguration = {
  id: string;
  active: boolean;
  name: string;
  card?: StripePaymentMethodSetting;
};

type PaymentMethodTurnedOn = { display_preference: { preference: 'on' } };

// Cards and the card wallets, which pay with a card (BUG-385).
export type PaymentMethodConfigurationCreateParams = {
  name: string;
  card: PaymentMethodTurnedOn;
  apple_pay: PaymentMethodTurnedOn;
  google_pay: PaymentMethodTurnedOn;
};

export type PaymentMethodConfigurationListParams = {
  active: true;
  limit: number;
  starting_after?: string;
};

export type StripePaymentMethodConfigurationList = {
  data: StripePaymentMethodConfiguration[];
  has_more: boolean;
};

export type StripeSubscription = unknown;
export const STRIPE_SUBSCRIPTION_STATUSES = [
  'active',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'past_due',
  'paused',
  'trialing',
  'unpaid',
] as const;
export type StripeSubscriptionStatus =
  (typeof STRIPE_SUBSCRIPTION_STATUSES)[number];
export type StripeSubscriptionResponseStatus =
  StripeSubscriptionStatus | StripeOtherString;

export function isValidStripeSubscriptionStatus(
  value: string,
): value is StripeSubscriptionStatus {
  return (STRIPE_SUBSCRIPTION_STATUSES as readonly string[]).includes(value);
}

export type StripeListedSubscription = {
  id?: string;
  status?: StripeSubscriptionResponseStatus;
};
export type StripeSubscriptionListParams = {
  customer: string;
  status?: StripeSubscriptionStatus | 'all';
  limit?: number;
};
export type StripeSubscriptionListResult = {
  data: StripeListedSubscription[];
};

export type StripeClient = {
  customers: {
    create(
      params: CustomerCreateParams,
      options?: StripeRequestOptions,
    ): Promise<StripeCustomer>;
    search: (
      params: CustomerSearchParams,
      options?: StripeRequestOptions,
    ) => Promise<StripeCustomerSearchResult>;
    retrieve(customerId: string): Promise<StripeRetrievedCustomer>;
  };
  checkout: {
    sessions: {
      create(
        params: CheckoutSessionCreateParams,
        options?: StripeRequestOptions,
      ): Promise<StripeCheckoutSession>;
      list(
        params: StripeCheckoutSessionListParams,
      ): Promise<StripeCheckoutSessionList>;
      retrieve(
        sessionId: string,
        params?: { expand?: string[] },
      ): Promise<StripeCheckoutSessionRetrieved>;
      expire(
        sessionId: string,
        params?: undefined,
        options?: StripeRequestOptions,
      ): Promise<StripeCheckoutSession>;
    };
  };
  subscriptions: {
    retrieve(
      subscriptionId: string,
      params?: { expand?: string[] },
      options?: StripeRequestOptions,
    ): Promise<StripeSubscription>;
    list(
      params: StripeSubscriptionListParams,
      options?: StripeRequestOptions,
    ): Promise<StripeSubscriptionListResult>;
    cancel(
      subscriptionId: string,
      params?: undefined,
      options?: StripeRequestOptions,
    ): Promise<StripeSubscription>;
    update(
      subscriptionId: string,
      params: SubscriptionUpdateParams,
      options?: StripeRequestOptions,
    ): Promise<StripeSubscription>;
  };
  setupIntents: {
    retrieve(
      setupIntentId: string,
      params?: { expand?: string[] },
    ): Promise<StripeSetupIntent>;
  };
  paymentMethods: {
    retrieve(paymentMethodId: string): Promise<StripePaymentMethod>;
    attach(
      paymentMethodId: string,
      params: { customer: string },
      options?: StripeRequestOptions,
    ): Promise<StripePaymentMethod>;
    detach(
      paymentMethodId: string,
      params?: undefined,
      options?: StripeRequestOptions,
    ): Promise<StripePaymentMethod>;
  };
  paymentMethodConfigurations: {
    list(
      params: PaymentMethodConfigurationListParams,
    ): Promise<StripePaymentMethodConfigurationList>;
    create(
      params: PaymentMethodConfigurationCreateParams,
      options?: StripeRequestOptions,
    ): Promise<StripePaymentMethodConfiguration>;
  };
  billingPortal: {
    sessions: {
      create(
        params: BillingPortalSessionCreateParams,
        options?: StripeRequestOptions,
      ): Promise<StripeBillingPortalSession>;
    };
    configurations: {
      list(
        params: BillingPortalConfigurationListParams,
      ): Promise<StripeBillingPortalConfigurationList>;
      create(
        params: BillingPortalConfigurationCreateParams,
        options?: StripeRequestOptions,
      ): Promise<StripeBillingPortalConfiguration>;
    };
  };
  webhooks: {
    constructEvent: (
      rawBody: string,
      signature: string,
      secret: string,
    ) => {
      id: string;
      type: string;
      created?: number;
      data: { object: unknown };
    };
  };
};

/** The Subscriptions API alone, for consumers that must not reach customers, Checkout or the portal. */
export type StripeSubscriptionsClient = Pick<StripeClient, 'subscriptions'>;

/** Checkout Sessions, Subscriptions and a Customer read: all the checkout adapter calls. */
export type StripeCheckoutSessionsClient = {
  checkout: StripeClient['checkout'];
  subscriptions: StripeClient['subscriptions'];
  customers: Pick<StripeClient['customers'], 'retrieve'>;
};
