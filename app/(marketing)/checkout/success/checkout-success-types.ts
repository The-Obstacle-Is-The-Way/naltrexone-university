import type { StripePriceIds } from '@/src/adapters/config/stripe-prices';
import type { StripeCallBudget } from '@/src/adapters/gateways/stripe/stripe-call-budget';
import type {
  AuthGateway,
  RateLimiter,
} from '@/src/application/ports/gateways';
import type {
  OperationalAlertKind,
  OperationalAlerts,
} from '@/src/application/ports/operational-alerts';
import type {
  StripeCustomerRepository,
  SubscriptionRepository,
} from '@/src/application/ports/repositories';
import type { SubscriptionStatus } from '@/src/domain/value-objects';

export type StripeCheckoutSessionLike = {
  mode?: unknown;
  status?: unknown;
  customer?: unknown;
  subscription?: unknown;
};

export type StripeSubscriptionLike = {
  id?: string;
  customer?: unknown;
  status?: string;
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  start_date?: number;
  billing_cycle_anchor?: number;
  metadata?: Record<string, string>;
  items?: {
    data?: Array<{
      current_period_end?: number;
      price?: { id?: string };
    }>;
  };
};

export type StripeClientLike = {
  checkout: {
    sessions: {
      retrieve: (
        sessionId: string,
        params?: { expand?: string[] },
      ) => Promise<StripeCheckoutSessionLike>;
    };
  };
  subscriptions: {
    retrieve: (subscriptionId: string) => Promise<StripeSubscriptionLike>;
  };
};

export type ClerkAuthLike = {
  userId: string | null;
  redirectToSignIn: (opts: { returnBackUrl: string | URL }) => never;
};

export type CheckoutSuccessLogger = {
  info: (context: Record<string, unknown>, message: string) => void;
  error: (context: Record<string, unknown>, message: string) => void;
  warn?: (context: Record<string, unknown>, message: string) => void;
};

export type CheckoutSuccessTransaction = {
  stripeCustomers: StripeCustomerRepository;
  subscriptions: SubscriptionRepository;
};

export type CheckoutSuccessDeps = {
  authGateway: AuthGateway;
  subscriptionVersions: Pick<
    SubscriptionRepository,
    'findObservationVersionByUserId'
  >;
  getClerkAuth: () => Promise<ClerkAuthLike>;
  logger: CheckoutSuccessLogger;
  // BUG-325: limits each signed-in user before the Clerk and Stripe calls.
  rateLimiter: Pick<RateLimiter, 'limit'>;
  stripe: StripeClientLike;
  stripeBudget?: StripeCallBudget | undefined;
  priceIds: StripePriceIds;
  appUrl: string;
  transaction: <T>(
    fn: (tx: CheckoutSuccessTransaction) => Promise<T>,
  ) => Promise<T>;
  // DEBT-559: returns at once, since the redirect after it waits for nothing.
  alertAfterReply?: (kind: OperationalAlertKind) => void;
};

export type SyncCheckoutSuccessInput = {
  sessionId: string | null;
};

/**
 * Synced subscription state consumed by the checkout-success interstitial.
 * Entitled outcomes resolve with the synced status so the page can render
 * status-driven confirmation copy. A purchase whose subscription names
 * another user resolves as that, with nothing written (DEBT-501 item 5).
 * Invalid, signed-out, and non-entitled outcomes redirect before returning;
 * their post-redirect return only surfaces when the redirect is intercepted
 * in tests.
 */
export type CheckoutSuccessSyncResult =
  { status: SubscriptionStatus } | { purchaseOnAnotherAccount: true };

export type CheckoutSuccessSearchParams = {
  session_id?: string | string[];
};

export type CheckoutSuccessContainerLike = {
  stripe: StripeClientLike;
  stripeBudget?: StripeCallBudget | undefined;
  createAuthGateway: () => AuthGateway;
  createRateLimiter: () => RateLimiter;
  logger: CheckoutSuccessLogger;
  env: {
    NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY: string;
    NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL: string;
    NEXT_PUBLIC_APP_URL: string;
  };
  db: {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T>;
  };
  createStripeCustomerRepository: (tx: unknown) => StripeCustomerRepository;
  createSubscriptionRepository: (tx?: unknown) => SubscriptionRepository;
  createOperationalAlerts: () => OperationalAlerts;
};

export type CheckoutSuccessModuleLoaders = {
  loadContainer: () => Promise<{ createRequestContainer: () => unknown }>;
  loadClerkServer: () => Promise<{ auth: () => Promise<ClerkAuthLike> }>;
  loadNextServer: () => Promise<{
    after: (work: () => Promise<void>) => void;
  }>;
};
