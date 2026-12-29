import type { User } from '@/src/domain/entities';
import type {
  SubscriptionPlan,
  SubscriptionStatus,
} from '@/src/domain/value-objects';

export type RequireUserOptions = {
  /**
   * Read the email from the identity provider first, instead of the stored
   * copy. For a use that sends the email outside the app, such as a Stripe
   * customer; it spends the provider's rate-limited allowance (DEBT-503).
   */
  currentEmail?: boolean;
};

export interface AuthGateway {
  /**
   * Returns the current authenticated user (internal UUID + email), or null.
   * Implementation lives in adapters and may create the DB user row on a
   * first visit.
   */
  getCurrentUser(): Promise<User | null>;

  /**
   * Returns the current authenticated user or throws ApplicationError('UNAUTHENTICATED').
   */
  requireUser(options?: RequireUserOptions): Promise<User>;
}

export type PaymentGatewayRequestOptions = {
  /**
   * Optional idempotency key provided by the client for this logical operation.
   *
   * Adapters may forward this to external providers (e.g., Stripe idempotency keys)
   * to make retries safe and avoid duplicate external side effects.
   */
  idempotencyKey?: string;
};

export type RenewalTermsSnapshot = {
  plan: SubscriptionPlan;
  amountCents: number;
  currency: 'usd';
  frequency: 'month' | 'year';
  disclosureVersion: string;
  termsVersion: string;
  termsHash: string;
  disclosureSnapshot: string;
  cancellationMethod: string;
};

export type CheckoutSessionInput = RenewalTermsSnapshot & {
  userId: string; // internal UUID
  externalCustomerId: string; // opaque external id
  successUrl: string;
  cancelUrl: string;
  /**
   * DEBT-414 F19b: the exact instant the trial ends, as the buyer was shown.
   * Absent for a paid checkout. The adapter creates nothing, and hands back no
   * page, that would leave less than seven full days before it.
   */
  trialEndsAt?: Date;
};

export type CheckoutSessionOutput = { url: string };

export type TrialPaymentMethodSetupSessionInput = RenewalTermsSnapshot & {
  userId: string;
  // BUG-308: prefilled on Stripe's page, which otherwise asks for it.
  email: string;
  externalCustomerId: string;
  externalSubscriptionId: string;
  trialEndsAt: Date;
  successUrl: string;
  cancelUrl: string;
};

export type TrialPaymentMethodSetupSessionOutput = {
  sessionId: string;
  url: string;
};

export type AttachTrialPaymentMethodInput = {
  sessionId: string;
  externalPaymentMethodId: string;
  externalCustomerId: string;
};

export type DetachTrialPaymentMethodInput = {
  sessionId: string;
  externalPaymentMethodId: string;
  externalCustomerId: string;
  // The Subscription the Session targeted, whose default the card may hold.
  externalSubscriptionId: string;
};

export type SetTrialSubscriptionDefaultPaymentMethodInput = {
  sessionId: string;
  externalPaymentMethodId: string;
  externalSubscriptionId: string;
};

// DEBT-414 F19b: the subscription a finished add-card page would save its card
// on, as the provider holds it now.
export type TrialCardSubscription = {
  status: SubscriptionStatus;
  /** Null when the subscription does not have one recognized plan. */
  plan: SubscriptionPlan | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  externalDefaultPaymentMethodId: string | null;
};

// DEBT-414 F05: which self-service features the billing portal offers. A
// trial offers no payment-method update, so a first card can be added only
// through the add-card flow that records consent to be charged.
export type PortalProfile = 'trial' | 'paid';

export type PortalSessionInput = {
  externalCustomerId: string; // opaque external id
  returnUrl: string;
  profile: PortalProfile;
  cancelSubscriptionId?: string;
};

export type PortalSessionOutput = { url: string };

export type CreateCustomerInput = {
  userId: string; // internal UUID
  clerkUserId: string; // opaque external id
  email: string;
};

export type CreateCustomerOutput = { externalCustomerId: string };

// A provider subscription normalized for our database.
export type SubscriptionObservation = {
  userId: string; // internal UUID
  externalCustomerId: string; // opaque external id
  externalSubscriptionId: string; // opaque external id
  plan: SubscriptionPlan; // domain plan (monthly/annual)
  status: SubscriptionStatus;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  // DEBT-414 F02: service start and billing anchor, for yearly reminders.
  startedAt: Date;
  billingCycleAnchor: Date;
};

export type InitialSubscriptionConsent = RenewalTermsSnapshot & {
  checkoutSessionId: string;
  userId: string;
  externalCustomerId: string;
  externalSubscriptionId: string;
  acceptedAt: Date;
  trialEndsAt: Date | null;
  // The original deadline, even when the completion is redelivered later.
  cancellationDeadline: Date;
};

export type CheckoutConsentResult =
  | { kind: 'verified'; evidence: InitialSubscriptionConsent }
  | {
      // Compare a recorded paid agreement, never write one without its deadline.
      kind: 'unusable';
      reason: 'consent_paid_period_advanced';
      datedTrial: false;
      currentPeriodStart: Date;
      offer: Omit<InitialSubscriptionConsent, 'cancellationDeadline'>;
    }
  | {
      kind: 'unusable';
      datedTrial: boolean;
      reason:
        | 'consent_marker_missing'
        | 'consent_evidence_invalid'
        | 'consent_identity_mismatch'
        | 'consent_trial_end_mismatch'
        | 'consent_disclosure_unverified'
        | 'consent_period_unverified';
    };

export type WebhookEventResult = {
  eventId: string;
  occurredAt?: Date;
  type:
    | 'checkout.session.completed'
    | 'customer.subscription.created'
    | 'customer.subscription.updated'
    | 'customer.subscription.deleted'
    | (string & {});
  subscriptionUpdate?: SubscriptionObservation;
  // The evidence decision is mandatory even if a malformed Session leaves
  // no safe customer or Session ID for the sibling Checkout sweep.
  completedSubscriptionCheckout?: {
    sessionId: string | null;
    externalCustomerId: string | null;
    consent: CheckoutConsentResult;
  };
  trialPaymentMethodSetupCompletion?: {
    sessionId: string;
    userId: string;
    externalCustomerId: string;
    externalSubscriptionId: string;
    plan: SubscriptionPlan;
    amountCents: number;
    currency: 'usd';
    frequency: 'month' | 'year';
    trialEndsAt: Date;
    disclosureVersion: string;
    termsVersion: string;
    termsHash: string;
    stripePaymentMethodId: string;
    acceptedAt: Date;
  };
  trialPaymentMethodSetupExpiration?: {
    sessionId: string;
    userId: string;
    externalCustomerId: string;
    externalSubscriptionId: string;
    plan: SubscriptionPlan;
    amountCents: number;
    currency: 'usd';
    frequency: 'month' | 'year';
    trialEndsAt: Date;
    disclosureVersion: string;
    termsVersion: string;
    termsHash: string;
    expiredAt: Date;
  };
};

export interface PaymentGateway {
  createCustomer(
    input: CreateCustomerInput,
    options?: PaymentGatewayRequestOptions,
  ): Promise<CreateCustomerOutput>;

  /**
   * Creates a checkout session for the selected plan.
   *
   * Callers may provide request options for application-level idempotency
   * plumbing, but adapters can intentionally choose provider-specific
   * idempotency. The Stripe adapter uses a deterministic key derived from
   * userId and plan so concurrent same-plan checkout starts collapse to one
   * active external session.
   */
  createCheckoutSession(
    input: CheckoutSessionInput,
    options?: PaymentGatewayRequestOptions,
  ): Promise<CheckoutSessionOutput>;

  createTrialPaymentMethodSetupSession(
    input: TrialPaymentMethodSetupSessionInput,
  ): Promise<TrialPaymentMethodSetupSessionOutput>;

  /**
   * DEBT-414 F19b: reads the subscription afresh, so a trial that has ended or
   * changed since the learner accepted its terms is seen before a card is
   * saved on it, whatever our database has recorded.
   */
  readTrialCardSubscription(input: {
    externalSubscriptionId: string;
  }): Promise<TrialCardSubscription>;

  attachTrialPaymentMethod(input: AttachTrialPaymentMethodInput): Promise<void>;

  detachTrialPaymentMethod(input: DetachTrialPaymentMethodInput): Promise<void>;

  setTrialSubscriptionDefaultPaymentMethod(
    input: SetTrialSubscriptionDefaultPaymentMethodInput,
  ): Promise<void>;

  readSubscription(input: {
    externalSubscriptionId: string;
  }): Promise<SubscriptionObservation>;

  createPortalSession(
    input: PortalSessionInput,
    options?: PaymentGatewayRequestOptions,
  ): Promise<PortalSessionOutput>;

  /**
   * BUG-321: the customer's subscriptions that block a new checkout, each
   * retrieved afresh and normalized. It only reads: nothing is cancelled or
   * changed.
   */
  listBlockingCustomerSubscriptions(input: {
    externalCustomerId: string;
  }): Promise<SubscriptionObservation[]>;

  /**
   * BUG-343: ends the customer's open subscription Checkout Sessions other
   * than the one kept, and, when given, created before `createdBefore`, so
   * none of them can create a second subscription. It rejects when one stays
   * open, so the caller can retry.
   */
  expireOtherOpenCheckoutSessions(input: {
    externalCustomerId: string;
    keepSessionId: string;
    createdBefore?: Date;
  }): Promise<void>;

  /**
   * BUG-385: sets the subscription's invoice payment methods to cards,
   * unless a default payment method that would pay them is not a card. A
   * repeat changes nothing, and a lasting refusal is logged, not thrown; it
   * rejects only when a later try could pass, so the caller can retry.
   */
  restrictSubscriptionInvoicesToCards(input: {
    externalSubscriptionId: string;
  }): Promise<void>;

  /**
   * Verifies signature and normalizes the Stripe event for the use case/controller.
   */
  processWebhookEvent(
    rawBody: string,
    signature: string,
  ): Promise<WebhookEventResult>;
}

export type RateLimitInput = {
  key: string;
  limit: number;
  /**
   * At most one day: counters are kept for a day, so a longer window would
   * forget its count while still open. The Postgres limiter refuses longer
   * ones (DEBT-505).
   */
  windowMs: number;
};

export type RateLimitResult = {
  success: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
};

export interface RateLimiter {
  limit(input: RateLimitInput): Promise<RateLimitResult>;
  pruneExpiredWindows(before: Date, limit: number): Promise<number>;
}
