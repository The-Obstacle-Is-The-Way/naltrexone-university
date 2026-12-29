import { isDeepStrictEqual } from 'node:util';
import { HTTP_INTERNAL_SERVER_ERROR } from '@/src/adapters/shared/http-status';
import type {
  CheckoutSessionCreateParams,
  CustomerSearchParams,
  StripeCheckoutSession,
  StripeCheckoutSessionRetrieved,
  StripeClient,
  StripeRequestOptions,
  StripeSetupIntent,
  StripeSubscriptionListParams,
  SubscriptionUpdateParams,
} from '@/src/adapters/shared/stripe-types';
import { FakeStripePaymentMethodConfigurations } from './fake-stripe-payment-method-configurations';
import { FakeStripePortalConfigurations } from './fake-stripe-portal-configurations';
import { idempotencyKeyReuseRefusal, stripeRefusal } from './stripe-refusal';

const CHECKOUT_SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;

// Stripe's Search page size when a request sets no limit.
const DEFAULT_SEARCH_LIMIT = 10;

// The one Search clause the customer adapter sends: an exact match on one
// metadata key.
const METADATA_EXACT_MATCH_QUERY = /^metadata\['([^']+)'\]:'([^']*)'$/;

// The fields the adapters read from a Subscription: the checkout preflight
// reads `id`/`status` from a listing; the webhook normalizer reads the rest
// from a retrieval.
type WebhookEvent = ReturnType<StripeClient['webhooks']['constructEvent']>;

type WebhookCall = { rawBody: string; signature: string; secret: string };

export type SeededSubscription = {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  start_date?: number;
  billing_cycle_anchor?: number;
  trial_start?: number | null;
  trial_end?: number | null;
  default_payment_method?: string | null;
  // Stripe answers null until a list is set (BUG-385's invoice step).
  payment_settings?: { payment_method_types: string[] | null };
  metadata?: Record<string, string>;
  items?: {
    data: Array<{
      current_period_start?: number;
      current_period_end?: number;
      price: { id: string };
    }>;
  };
};

type SeededCustomer = {
  id: string;
  metadata: Record<string, string>;
  // The customer's invoice_settings.default_payment_method, by id.
  invoiceDefaultPaymentMethod?: string | null;
  // An older kind of default, which Stripe still charges when it is set.
  defaultSource?: string | null;
};

type TrackedCheckoutSession = StripeCheckoutSessionRetrieved & {
  customer?: string | undefined;
};

type CreateCall = {
  params: CheckoutSessionCreateParams;
  options?: StripeRequestOptions | undefined;
};

type ListCall = Parameters<StripeClient['checkout']['sessions']['list']>[0];

// A list hook runs after a listing is recorded and before it is answered; a
// test awaits inside it to sequence concurrent callers. It models no Stripe
// behavior and is not contract-tested.
type ListHook = (params: ListCall) => void | Promise<void>;

// A Subscription retrieve override runs after the retrieval is recorded and
// bends what it returns: a test awaits inside it to hold a retrieval open, or
// throws or returns a Subscription Stripe could not send. It models no Stripe
// behavior and is not contract-tested.
type SubscriptionRetrieveOverride = (
  subscription: SeededSubscription,
) => SeededSubscription | Promise<SeededSubscription>;

// A cancel hook runs after the cancel is recorded and before it is applied:
// it injects a caller-supplied error by throwing, or stages a Subscription
// canceled elsewhere (markSubscriptionCanceled), which the contracted 404 then
// answers. It models no Stripe behavior and is not contract-tested.
type SubscriptionCancelHook = (
  subscriptionId: string,
  options?: StripeRequestOptions,
) => void | Promise<void>;

// Awaited after a Subscription listing is recorded and before it is answered,
// so a case can hold a caller inside its listing.
type SubscriptionListHook = (
  params: StripeSubscriptionListParams,
) => void | Promise<void>;

type SubscriptionUpdateCall = {
  subscriptionId: string;
  params: SubscriptionUpdateParams;
  options?: StripeRequestOptions | undefined;
};

// `type` is read only when a Subscription read expands the PaymentMethod;
// unset, it is a card, as every PaymentMethod the contract seeds is.
type SeededPaymentMethod = {
  id: string;
  customer: string | null;
  type?: string;
};

// Stripe retires a detached PaymentMethod: it can never be attached again.
type StoredPaymentMethod = SeededPaymentMethod & { detached: boolean };

type PaymentMethodAttachCall = {
  paymentMethodId: string;
  customer: string;
  options?: StripeRequestOptions | undefined;
};

// An attach override bends only what `paymentMethods.attach` returns (a case
// hands back a response Stripe could not send); the stored PaymentMethod
// stays attached as requested. It models no Stripe behavior and is not
// contract-tested.
type PaymentMethodAttachOverride = (
  paymentMethod: SeededPaymentMethod,
) => SeededPaymentMethod;

type PaymentMethodDetachCall = {
  paymentMethodId: string;
  options?: StripeRequestOptions | undefined;
};

// True for an injected fault shaped like a 5xx answer from Stripe.
function isServerErrorResponse(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (!('statusCode' in error)) return false;
  const { statusCode } = error;
  return (
    typeof statusCode === 'number' && statusCode >= HTTP_INTERNAL_SERVER_ERROR
  );
}

// Stripe's 400 for a PaymentMethod request its state forbids; the fields and
// messages are verified against TEST mode by the contract's eighth scenario.
function invalidPaymentMethodRequest(message: string, param?: string): Error {
  return stripeRefusal(message, {
    type: 'StripeInvalidRequestError',
    rawType: 'invalid_request_error',
    statusCode: 400,
    ...(param ? { param } : {}),
  });
}

function requirePaymentMethod(
  seeded: StoredPaymentMethod[],
  paymentMethodId: string,
): StoredPaymentMethod {
  const paymentMethod = seeded.find(
    (candidate) => candidate.id === paymentMethodId,
  );
  if (!paymentMethod) {
    throw new Error(`Missing fake PaymentMethod: ${paymentMethodId}`);
  }
  return paymentMethod;
}

type SubscriptionCancelCall = {
  subscriptionId: string;
  options?: StripeRequestOptions | undefined;
};

type RetrieveRequest = {
  sessionId: string;
  params?: { expand?: string[] } | undefined;
};

type SetupIntentRetrieveRequest = {
  setupIntentId: string;
  params?: { expand?: string[] } | undefined;
};

type ExpireCall = {
  sessionId: string;
  options?: StripeRequestOptions | undefined;
};

// An expire fault runs after the call is recorded and before the fake
// answers. It injects a caller-supplied error by throwing, or changes the
// Session (completing or expiring it) so the fake's own refusal answers. It
// is not contract-tested. One fault shape is modeled: an error whose
// `statusCode` is 500 or more, thrown for an expire that carries an
// idempotency key, is saved under that key and replayed (see `expire`).
type ExpireFault = (
  sessionId: string,
  options?: StripeRequestOptions,
) => void | Promise<void>;

type RetrieveOverride = (
  session: StripeCheckoutSessionRetrieved,
) => StripeCheckoutSessionRetrieved | Promise<StripeCheckoutSessionRetrieved>;

// A create-response override bends only what `create` returns (fresh or
// replayed); the stored Session and the saved idempotent response stay as
// created. It models no Stripe behavior and is not contract-tested.
type CreateResponseOverride = (
  session: StripeCheckoutSession,
) => StripeCheckoutSession | Promise<StripeCheckoutSession>;

// A create fault runs after the call is recorded and before any idempotent
// replay or session creation; it injects a caller-supplied error by throwing.
// It models no Stripe fault shape and is not contract-tested: the parameter
// mismatch error below remains the only contracted create failure.
type CreateFault = (
  params: CheckoutSessionCreateParams,
  options?: StripeRequestOptions,
) => void | Promise<void>;

function cloneSession(session: TrackedCheckoutSession): TrackedCheckoutSession {
  const lineItems = session.line_items
    ? session.line_items.data
      ? {
          data: session.line_items.data.map((item) =>
            item.price ? { price: { ...item.price } } : {},
          ),
        }
      : {}
    : undefined;
  return {
    ...session,
    ...(session.metadata === undefined
      ? {}
      : {
          metadata: session.metadata
            ? { ...session.metadata }
            : session.metadata,
        }),
    ...(lineItems ? { line_items: lineItems } : {}),
    ...(session.payment_method_types
      ? { payment_method_types: [...session.payment_method_types] }
      : {}),
  };
}

export class FakeStripeCheckoutClient implements StripeClient {
  readonly createCalls: CreateCall[] = [];
  readonly listCalls: ListCall[] = [];
  readonly retrieveCalls: string[] = [];
  readonly retrieveRequests: RetrieveRequest[] = [];
  readonly expireCalls: ExpireCall[] = [];

  private readonly savedResponsesByIdempotencyKey = new Map<
    string,
    TrackedCheckoutSession
  >();
  private readonly savedExpireResponsesByIdempotencyKey = new Map<
    string,
    StripeCheckoutSession
  >();
  private readonly savedExpireFailuresByIdempotencyKey = new Map<
    string,
    unknown
  >();
  private readonly savedParamsByIdempotencyKey = new Map<
    string,
    CheckoutSessionCreateParams
  >();
  private readonly liveSessionsById = new Map<string, TrackedCheckoutSession>();
  private retrieveOverride: RetrieveOverride | null = null;
  private accountPaymentMethodTypes: string[] = ['card'];
  private listHook: ListHook | null = null;
  private createResponseOverride: CreateResponseOverride | null = null;
  private createFault: CreateFault | null = null;
  private expireFault: ExpireFault | null = null;
  private sessionSequence = 0;
  private customerSequence = 0;

  constructor(private readonly nowMs: () => number = Date.now) {}

  // Search answers from seeded Customers at once. Stripe indexes a new
  // Customer after a delay, normally under a minute, and in TEST mode a later
  // read can briefly miss one an earlier read returned; the contract's seventh
  // scenario proves the settled answers match. `create` stays a canned id.
  readonly customers: StripeClient['customers'] &
    Required<Pick<StripeClient['customers'], 'search'>> & {
      readonly seeded: SeededCustomer[];
      readonly searchCalls: CustomerSearchParams[];
      readonly retrieveCalls: string[];
    } = {
    seeded: [],
    searchCalls: [],
    retrieveCalls: [],
    create: async () => ({ id: 'cus_fake_checkout' }),
    async search(params) {
      this.searchCalls.push({ ...params });
      const clause = METADATA_EXACT_MATCH_QUERY.exec(params.query);
      if (!clause) {
        throw new Error(
          `FakeStripeCheckoutClient models only a single metadata exact-match Search: ${params.query}`,
        );
      }
      const [, key = '', value = ''] = clause;
      // Stripe's exact-match operator compares case-insensitively.
      const data = this.seeded
        .filter(
          (customer) =>
            customer.metadata[key]?.toLowerCase() === value.toLowerCase(),
        )
        .slice(0, params.limit ?? DEFAULT_SEARCH_LIMIT)
        .map((customer) => ({ id: customer.id }));
      return { data };
    },
    // Serves a seeded Customer by id with its metadata and defaults, a deleted
    // one as deleted without metadata, and refuses an id it never held with
    // Stripe's 404 resource_missing.
    retrieve: async (customerId) => {
      this.customers.retrieveCalls.push(customerId);
      if (this.customerRetrieveFault) throw this.customerRetrieveFault;
      if (this.deletedCustomerIds.has(customerId)) {
        return { id: customerId, deleted: true };
      }
      const customer = this.customers.seeded.find(
        (candidate) => candidate.id === customerId,
      );
      if (!customer) {
        throw stripeRefusal(`No such customer: '${customerId}'`, {
          type: 'StripeInvalidRequestError',
          rawType: 'invalid_request_error',
          code: 'resource_missing',
          statusCode: 404,
          param: 'id',
        });
      }
      return {
        id: customer.id,
        metadata: { ...customer.metadata },
        invoice_settings: {
          default_payment_method: customer.invoiceDefaultPaymentMethod ?? null,
        },
        default_source: customer.defaultSource ?? null,
      };
    },
  };

  // Test seam: a Customer read is recorded, then throws this error. It models
  // no Stripe fault shape.
  private customerRetrieveFault: Error | null = null;

  setCustomerRetrieveFault(fault: Error | null): void {
    this.customerRetrieveFault = fault;
  }

  private readonly deletedCustomerIds = new Set<string>();

  // Deletes a seeded Customer as Stripe does: Search no longer finds it, a
  // read by id answers it as deleted, and its Subscriptions are canceled.
  deleteCustomer(customerId: string): void {
    const index = this.customers.seeded.findIndex(
      (candidate) => candidate.id === customerId,
    );
    if (index === -1) {
      throw new Error(
        `FakeStripeCheckoutClient holds no Customer ${customerId}`,
      );
    }
    this.customers.seeded.splice(index, 1);
    this.deletedCustomerIds.add(customerId);
    // Stripe's Delete a customer "immediately cancels any active
    // subscriptions on the customer".
    for (const subscription of this.subscriptions.seeded) {
      if (subscription.customer === customerId) {
        subscription.status = 'canceled';
      }
    }
  }

  // Seeds a Customer that Search can find; returns its id.
  seedCustomer(
    metadata: Record<string, string>,
    options?: {
      id?: string;
      invoiceDefaultPaymentMethod?: string;
      defaultSource?: string;
    },
  ): string {
    this.customerSequence += 1;
    const id = options?.id ?? `cus_fake_${this.customerSequence}`;
    this.customers.seeded.push({
      id,
      metadata: { ...metadata },
      ...(options?.invoiceDefaultPaymentMethod
        ? { invoiceDefaultPaymentMethod: options.invoiceDefaultPaymentMethod }
        : {}),
      ...(options?.defaultSource
        ? { defaultSource: options.defaultSource }
        : {}),
    });
    return id;
  }

  // A Subscription read with `expand` answers each named path as Stripe does:
  // the default PaymentMethod as an object with its type, and the customer as
  // an object whose invoice default is expanded too. It refuses a path it
  // does not model, and will not invent a Customer it does not hold.
  private expandSubscription(
    subscription: SeededSubscription,
    expand: readonly string[],
  ): unknown {
    const expanded: Record<string, unknown> = { ...subscription };
    for (const path of expand) {
      if (path === 'default_payment_method') {
        expanded.default_payment_method = subscription.default_payment_method
          ? this.expandedPaymentMethod(subscription.default_payment_method)
          : null;
      } else if (path === 'customer.invoice_settings.default_payment_method') {
        expanded.customer = this.expandedCustomer(subscription.customer);
      } else {
        throw new Error(
          `FakeStripeCheckoutClient does not model expanding ${path} on a Subscription`,
        );
      }
    }
    return expanded;
  }

  private expandedPaymentMethod(paymentMethodId: string) {
    const { id, customer, type } = requirePaymentMethod(
      this.paymentMethods.seeded,
      paymentMethodId,
    );
    return { id, customer, type: type ?? 'card' };
  }

  private expandedCustomer(customerId: string) {
    if (this.deletedCustomerIds.has(customerId)) {
      return { id: customerId, deleted: true };
    }
    const customer = this.customers.seeded.find(
      (candidate) => candidate.id === customerId,
    );
    if (!customer) {
      throw new Error(
        `FakeStripeCheckoutClient holds no Customer ${customerId} to expand`,
      );
    }
    const invoiceDefault = customer.invoiceDefaultPaymentMethod ?? null;
    return {
      id: customer.id,
      metadata: { ...customer.metadata },
      invoice_settings: {
        default_payment_method: invoiceDefault
          ? this.expandedPaymentMethod(invoiceDefault)
          : null,
      },
    };
  }

  readonly checkout: StripeClient['checkout'] = {
    sessions: {
      create: async (params, options) => {
        this.createCalls.push({
          params: structuredClone(params),
          ...(options ? { options: { ...options } } : {}),
        });
        if (this.createFault) {
          await this.createFault(params, options);
        }

        const idempotencyKey = options?.idempotencyKey;
        if (idempotencyKey) {
          const saved = this.savedResponsesByIdempotencyKey.get(idempotencyKey);
          if (saved) {
            const savedParams =
              this.savedParamsByIdempotencyKey.get(idempotencyKey);
            if (!savedParams || !isDeepStrictEqual(savedParams, params)) {
              // The fields and adapter-matched "same parameters" phrase are
              // verified against Stripe TEST mode by the DEBT-472 contract.
              throw idempotencyKeyReuseRefusal();
            }
            return this.respondToCreate(cloneSession(saved));
          }
        }

        const session = this.createOpenSession(params);
        this.liveSessionsById.set(session.id, cloneSession(session));
        if (idempotencyKey) {
          this.savedResponsesByIdempotencyKey.set(
            idempotencyKey,
            cloneSession(session),
          );
          this.savedParamsByIdempotencyKey.set(
            idempotencyKey,
            structuredClone(params),
          );
        }
        return this.respondToCreate(cloneSession(session));
      },
      list: async (params) => {
        this.listCalls.push({ ...params });
        if (this.listHook) {
          await this.listHook(params);
        }
        const sorted = Array.from(this.liveSessionsById.values())
          .filter(
            (session) =>
              session.customer === params.customer &&
              (params.status === undefined || session.status === params.status),
          )
          .sort((left, right) => {
            const createdDifference =
              (right.created ?? 0) - (left.created ?? 0);
            return createdDifference || right.id.localeCompare(left.id);
          });
        const cursorIndex = params.starting_after
          ? sorted.findIndex((session) => session.id === params.starting_after)
          : -1;
        if (params.starting_after && cursorIndex < 0) {
          throw new Error('Missing fake Checkout Session pagination cursor');
        }
        const startIndex = cursorIndex + 1;
        const data = sorted
          .slice(startIndex, startIndex + params.limit)
          .map(cloneSession);
        return {
          data,
          has_more: startIndex + data.length < sorted.length,
        };
      },
      retrieve: async (sessionId, params) => {
        this.retrieveCalls.push(sessionId);
        this.retrieveRequests.push({
          sessionId,
          ...(params ? { params: structuredClone(params) } : {}),
        });
        const session = this.liveSessionsById.get(sessionId);
        if (!session) {
          throw new Error(`Missing fake Checkout Session: ${sessionId}`);
        }
        const snapshot = cloneSession(session);
        return this.retrieveOverride
          ? cloneSession(await this.retrieveOverride(snapshot))
          : snapshot;
      },
      // Expires an open Session once and saves the answer under its key, so
      // a repeat with that key replays it. Any other expire of a Session that
      // is not open is refused with Stripe's 400 naming its status, and an
      // unknown id with its 404. The contract's twelfth scenario proves the
      // replay, the refusal of an expired Session and the 404 against TEST
      // mode; Stripe refused a completed Session the same way by hand.
      expire: async (sessionId, _params, options) => {
        this.expireCalls.push({
          sessionId,
          ...(options ? { options: { ...options } } : {}),
        });
        const idempotencyKey = options?.idempotencyKey;
        if (this.expireFault) {
          try {
            await this.expireFault(sessionId, options);
          } catch (error) {
            // Stripe saves the first answer an endpoint gives under an
            // idempotency key, server errors included, and replays it to
            // later requests with that key (API reference, "Idempotent
            // requests"). So a 5xx fault is saved when its key holds no
            // answer yet. No other fault is saved: one with no status models
            // a failure Stripe never answered, and whether Stripe saves a
            // given 4xx is not modeled. TEST mode cannot be made to answer
            // 500, so this is not in the shared contract.
            if (
              idempotencyKey &&
              isServerErrorResponse(error) &&
              !this.savedExpireFailuresByIdempotencyKey.has(idempotencyKey) &&
              !this.savedExpireResponsesByIdempotencyKey.has(idempotencyKey)
            ) {
              this.savedExpireFailuresByIdempotencyKey.set(
                idempotencyKey,
                error,
              );
            }
            throw error;
          }
        }
        if (
          idempotencyKey &&
          this.savedExpireFailuresByIdempotencyKey.has(idempotencyKey)
        ) {
          throw this.savedExpireFailuresByIdempotencyKey.get(idempotencyKey);
        }
        const saved = idempotencyKey
          ? this.savedExpireResponsesByIdempotencyKey.get(idempotencyKey)
          : undefined;
        if (saved) return cloneSession(saved);
        const session = this.liveSessionsById.get(sessionId);
        if (!session) {
          throw stripeRefusal(`No such checkout session: '${sessionId}'`, {
            type: 'StripeInvalidRequestError',
            rawType: 'invalid_request_error',
            code: 'resource_missing',
            statusCode: 404,
            param: 'session',
          });
        }
        if (session.status !== 'open') {
          throw stripeRefusal(
            `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of \`${session.status}\`.`,
            {
              type: 'StripeInvalidRequestError',
              rawType: 'invalid_request_error',
              statusCode: 400,
            },
          );
        }
        this.markExpired(sessionId);
        const expired = this.getLiveSession(sessionId);
        if (idempotencyKey) {
          this.savedExpireResponsesByIdempotencyKey.set(
            idempotencyKey,
            cloneSession(expired),
          );
        }
        return expired;
      },
    },
  };

  // Seeded Subscriptions are listed by exact customer (and status), retrieved
  // by id and canceled once; the list, retrieve and cancel shapes are proven
  // against Stripe TEST mode by the shared contract. A second cancel, like an
  // unknown id, gets Stripe's 404 resource_missing although the canceled
  // Subscription stays retrievable. Cancel ignores idempotency keys, as Stripe
  // does for DELETE requests: a repeat under the same key is still a 404.
  // `list` and `cancel` read `this`, as the SDK methods do, so a detached
  // call fails the way an unbound SDK method would.
  readonly subscriptions: NonNullable<StripeClient['subscriptions']> &
    Required<
      Pick<
        NonNullable<StripeClient['subscriptions']>,
        'list' | 'cancel' | 'update'
      >
    > & {
      readonly seeded: SeededSubscription[];
      readonly listCalls: StripeSubscriptionListParams[];
      readonly retrieveCalls: string[];
      readonly cancelCalls: SubscriptionCancelCall[];
      readonly updateCalls: SubscriptionUpdateCall[];
      // Reads a seeded PaymentMethod's customer for update's ownership rule.
      readonly paymentMethodCustomer: (
        paymentMethodId: string,
      ) => string | null;
      readonly expand: (
        subscription: SeededSubscription,
        expand: readonly string[],
      ) => unknown;
      retrieveOverride: SubscriptionRetrieveOverride | null;
      cancelHook: SubscriptionCancelHook | null;
      listHook: SubscriptionListHook | null;
    } = {
    seeded: [],
    listCalls: [],
    retrieveCalls: [],
    cancelCalls: [],
    updateCalls: [],
    paymentMethodCustomer: (paymentMethodId) =>
      this.paymentMethods.seeded.find(
        (candidate) => candidate.id === paymentMethodId,
      )?.customer ?? null,
    expand: (subscription, expand) =>
      this.expandSubscription(subscription, expand),
    retrieveOverride: null,
    cancelHook: null,
    listHook: null,
    async cancel(subscriptionId, _params, options) {
      this.cancelCalls.push({
        subscriptionId,
        ...(options ? { options: { ...options } } : {}),
      });
      if (this.cancelHook) {
        await this.cancelHook(subscriptionId, options);
      }
      const subscription = this.seeded.find(
        (candidate) => candidate.id === subscriptionId,
      );
      if (!subscription || subscription.status === 'canceled') {
        throw stripeRefusal(`No such subscription: '${subscriptionId}'`, {
          type: 'StripeInvalidRequestError',
          rawType: 'invalid_request_error',
          code: 'resource_missing',
          statusCode: 404,
          param: 'id',
        });
      }
      subscription.status = 'canceled';
      return structuredClone(subscription);
    },
    async update(subscriptionId, params, options) {
      this.updateCalls.push({
        subscriptionId,
        params: structuredClone(params),
        ...(options ? { options: { ...options } } : {}),
      });
      const subscription = this.seeded.find(
        (candidate) => candidate.id === subscriptionId,
      );
      if (!subscription) {
        throw new Error(`Missing fake Subscription: ${subscriptionId}`);
      }
      if ('payment_settings' in params) {
        subscription.payment_settings = {
          payment_method_types: [
            ...params.payment_settings.payment_method_types,
          ],
        };
        return structuredClone(subscription);
      }
      // An empty value clears the default, as on Stripe.
      if (params.default_payment_method === '') {
        subscription.default_payment_method = null;
        return structuredClone(subscription);
      }
      if (
        this.paymentMethodCustomer(params.default_payment_method) !==
        subscription.customer
      ) {
        throw invalidPaymentMethodRequest(
          `The customer does not have a payment method with the ID ${params.default_payment_method}. The payment method must be attached to the customer.`,
          'payment_method',
        );
      }
      subscription.default_payment_method = params.default_payment_method;
      return structuredClone(subscription);
    },
    async list(params) {
      this.listCalls.push({ ...params });
      if (this.listHook) {
        await this.listHook(params);
      }
      const data = this.seeded
        .filter(
          (subscription) =>
            subscription.customer === params.customer &&
            (params.status === 'all' ||
              (params.status === undefined
                ? subscription.status !== 'canceled'
                : subscription.status === params.status)),
        )
        .slice(0, params.limit ?? 10)
        .map((subscription) => structuredClone(subscription));
      return { data };
    },
    async retrieve(subscriptionId, params) {
      this.retrieveCalls.push(subscriptionId);
      const subscription = this.seeded.find(
        (candidate) => candidate.id === subscriptionId,
      );
      if (!subscription) {
        throw new Error(`Missing fake Subscription: ${subscriptionId}`);
      }
      const retrieved = structuredClone(subscription);
      const answered = this.retrieveOverride
        ? await this.retrieveOverride(retrieved)
        : retrieved;
      return params?.expand ? this.expand(answered, params.expand) : answered;
    },
  };

  // Seeded PaymentMethods are retrieved, attached and detached by id; attach
  // and detach follow Stripe's rules for a PaymentMethod's customer, including
  // that a detached PaymentMethod is retired, as the contract's eighth scenario
  // proves against TEST mode.
  readonly paymentMethods: Required<
    NonNullable<StripeClient['paymentMethods']>
  > & {
    readonly seeded: StoredPaymentMethod[];
    readonly retrieveCalls: string[];
    readonly attachCalls: PaymentMethodAttachCall[];
    readonly detachCalls: PaymentMethodDetachCall[];
    attachOverride: PaymentMethodAttachOverride | null;
  } = {
    seeded: [],
    retrieveCalls: [],
    attachCalls: [],
    detachCalls: [],
    attachOverride: null,
    async retrieve(paymentMethodId) {
      this.retrieveCalls.push(paymentMethodId);
      const { id, customer } = requirePaymentMethod(
        this.seeded,
        paymentMethodId,
      );
      return { id, customer };
    },
    async attach(paymentMethodId, params, options) {
      this.attachCalls.push({
        paymentMethodId,
        customer: params.customer,
        ...(options ? { options: { ...options } } : {}),
      });
      const paymentMethod = requirePaymentMethod(this.seeded, paymentMethodId);
      if (paymentMethod.detached) {
        throw invalidPaymentMethodRequest(
          'This PaymentMethod was previously used without being attached to a Customer or was detached from a Customer, and may not be used again.',
        );
      }
      if (
        paymentMethod.customer &&
        paymentMethod.customer !== params.customer
      ) {
        throw invalidPaymentMethodRequest(
          'The payment method you provided has already been attached to a customer.',
        );
      }
      paymentMethod.customer = params.customer;
      const attached = {
        id: paymentMethod.id,
        customer: paymentMethod.customer,
      };
      return this.attachOverride ? this.attachOverride(attached) : attached;
    },
    async detach(paymentMethodId, _params, options) {
      this.detachCalls.push({
        paymentMethodId,
        ...(options ? { options: { ...options } } : {}),
      });
      const paymentMethod = requirePaymentMethod(this.seeded, paymentMethodId);
      if (!paymentMethod.customer) {
        throw invalidPaymentMethodRequest(
          'The payment method you provided is not attached to a customer so detachment is impossible.',
        );
      }
      paymentMethod.customer = null;
      paymentMethod.detached = true;
      return { id: paymentMethod.id, customer: null };
    },
  };

  seedPaymentMethod(paymentMethod: SeededPaymentMethod): void {
    this.paymentMethods.seeded.push({ ...paymentMethod, detached: false });
  }

  setPaymentMethodAttachOverride(
    override: PaymentMethodAttachOverride | null,
  ): void {
    this.paymentMethods.attachOverride = override;
  }

  seedSubscription(subscription: SeededSubscription): void {
    this.subscriptions.seeded.push({
      ...structuredClone(subscription),
      payment_settings: subscription.payment_settings
        ? structuredClone(subscription.payment_settings)
        : { payment_method_types: null },
    });
  }

  // Cancels a seeded Subscription outside the API, as another actor would.
  markSubscriptionCanceled(subscriptionId: string): void {
    const subscription = this.subscriptions.seeded.find(
      (candidate) => candidate.id === subscriptionId,
    );
    if (!subscription) {
      throw new Error(`Missing fake Subscription: ${subscriptionId}`);
    }
    subscription.status = 'canceled';
  }

  setSubscriptionRetrieveOverride(
    override: SubscriptionRetrieveOverride | null,
  ): void {
    this.subscriptions.retrieveOverride = override;
  }

  setSubscriptionCancelHook(hook: SubscriptionCancelHook | null): void {
    this.subscriptions.cancelHook = hook;
  }

  setSubscriptionListHook(hook: SubscriptionListHook | null): void {
    this.subscriptions.listHook = hook;
  }

  // The clock is read lazily: class fields initialize before `nowMs` is set.
  readonly portalConfigurations = new FakeStripePortalConfigurations(() =>
    this.nowMs(),
  );

  readonly paymentMethodConfigurations =
    new FakeStripePaymentMethodConfigurations();

  readonly billingPortal: StripeClient['billingPortal'] = {
    sessions: {
      create: async () => ({ url: 'https://billing.stripe.test/session' }),
    },
    configurations: this.portalConfigurations,
  };

  // Webhook verification is Stripe's; the fake never verifies. With an event
  // injected it records the call and hands the event back, otherwise it
  // throws as before. The recorded call proves the adapter's plumbing of
  // body, signature and secret; the event shapes stay hand-built test data.
  readonly webhookCalls: WebhookCall[] = [];
  private webhookEvent: WebhookEvent | null = null;

  readonly webhooks: StripeClient['webhooks'] = {
    constructEvent: (rawBody, signature, secret) => {
      this.webhookCalls.push({ rawBody, signature, secret });
      if (!this.webhookEvent) {
        throw new Error('FakeStripeCheckoutClient does not process webhooks');
      }
      return structuredClone(this.webhookEvent);
    },
  };

  setWebhookEvent(event: WebhookEvent | null): void {
    this.webhookEvent = event ? structuredClone(event) : null;
  }

  // Seeded SetupIntents are retrieved by id and returned as seeded, whatever
  // `expand` asks for: a case seeds the payment method in the shape it needs.
  // The processor reads the status and the expanded payment method's id and
  // type. `retrieveRequests` records each call's params.
  readonly setupIntents: NonNullable<StripeClient['setupIntents']> & {
    readonly seeded: StripeSetupIntent[];
    readonly retrieveCalls: string[];
    readonly retrieveRequests: SetupIntentRetrieveRequest[];
  } = {
    seeded: [],
    retrieveCalls: [],
    retrieveRequests: [],
    async retrieve(setupIntentId, params) {
      this.retrieveCalls.push(setupIntentId);
      this.retrieveRequests.push({
        setupIntentId,
        ...(params ? { params } : {}),
      });
      const intent = this.seeded.find(
        (candidate) => candidate.id === setupIntentId,
      );
      if (!intent) {
        throw new Error(`Missing fake SetupIntent: ${setupIntentId}`);
      }
      return structuredClone(intent);
    },
  };

  seedSetupIntent(intent: StripeSetupIntent): void {
    this.setupIntents.seeded.push(structuredClone(intent));
  }

  // A completed subscription-mode Session names the Subscription it created;
  // a case passes that id when it stages the completion. It is synthetic.
  markComplete(sessionId: string, subscriptionId?: string): void {
    this.setTerminalState(sessionId, 'complete');
    if (subscriptionId === undefined) return;
    const session = this.liveSessionsById.get(sessionId);
    if (session) {
      this.liveSessionsById.set(sessionId, {
        ...session,
        subscription: subscriptionId,
      });
    }
  }

  markExpired(sessionId: string): void {
    this.setTerminalState(sessionId, 'expired');
  }

  // Models the methods the account enables in Stripe's payment-method
  // settings, an action outside the adapter (BUG-385). A Session keeps the
  // methods it was created with; whether Stripe's does after a settings
  // change is not contracted, and the adapter is safe either way.
  setAccountPaymentMethodTypes(types: readonly string[]): void {
    this.accountPaymentMethodTypes = [...types];
  }

  setRetrieveOverride(override: RetrieveOverride | null): void {
    this.retrieveOverride = override;
  }

  setListHook(hook: ListHook | null): void {
    this.listHook = hook;
  }

  setCreateResponseOverride(override: CreateResponseOverride | null): void {
    this.createResponseOverride = override;
  }

  private async respondToCreate(
    session: StripeCheckoutSession,
  ): Promise<StripeCheckoutSession> {
    return this.createResponseOverride
      ? await this.createResponseOverride(session)
      : session;
  }

  setCreateFault(fault: CreateFault | null): void {
    this.createFault = fault;
  }

  setExpireFault(fault: ExpireFault | null): void {
    this.expireFault = fault;
  }

  private createOpenSession(
    params: CheckoutSessionCreateParams,
  ): TrackedCheckoutSession {
    this.sessionSequence += 1;
    const created = Math.floor(this.nowMs() / 1000);
    const id = `cs_fake_${this.sessionSequence}`;
    const session: TrackedCheckoutSession = {
      id,
      url: `https://checkout.stripe.test/${id}`,
      created,
      status: 'open',
      expires_at: Math.floor(
        (this.nowMs() + CHECKOUT_SESSION_LIFETIME_MS) / 1000,
      ),
      mode: params.mode,
      metadata: params.metadata ? { ...params.metadata } : null,
      // Stripe offers the methods the account enables, narrowed by the
      // allow-list; the contract proves a card-only allow-list reads back
      // as ['card'] against TEST mode, whose account enables more.
      payment_method_types: this.offeredPaymentMethodTypes(params),
      ...(params.mode === 'setup'
        ? {}
        : {
            customer: params.customer,
            ...(params.payment_method_collection === undefined
              ? {}
              : {
                  payment_method_collection: params.payment_method_collection,
                }),
            line_items: {
              data: params.line_items.map((item) => ({
                price: { id: item.price },
              })),
            },
          }),
    };
    return session;
  }

  private offeredPaymentMethodTypes(
    params: CheckoutSessionCreateParams,
  ): string[] {
    const allowed = params.allowed_payment_method_types;
    if (allowed === undefined) return [...this.accountPaymentMethodTypes];
    return this.accountPaymentMethodTypes.filter((type) =>
      allowed.some((allowedType) => allowedType === type),
    );
  }

  private setTerminalState(
    sessionId: string,
    status: 'complete' | 'expired',
  ): void {
    const session = this.liveSessionsById.get(sessionId);
    if (!session) {
      throw new Error(`Missing fake Checkout Session: ${sessionId}`);
    }
    this.liveSessionsById.set(sessionId, {
      ...session,
      status,
      url: null,
    });
  }

  private getLiveSession(sessionId: string): StripeCheckoutSession {
    const session = this.liveSessionsById.get(sessionId);
    if (!session) {
      throw new Error(`Missing fake Checkout Session: ${sessionId}`);
    }
    return cloneSession(session);
  }
}
