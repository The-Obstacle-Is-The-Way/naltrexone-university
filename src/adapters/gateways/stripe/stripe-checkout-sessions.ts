// WHY large-file: checkout creation is billing-critical and keeps idempotency, concurrent-checkout-race handling, existing-session recovery, trial params, and Stripe error mapping in one reviewed adapter seam.
import { createHash } from 'node:crypto';
import type { StripePriceIds } from '@/src/adapters/config/stripe-prices';
import { getStripePriceId } from '@/src/adapters/config/stripe-prices';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import {
  type CheckoutPaymentMethodType,
  type CheckoutSessionCreateParams,
  isValidStripeSubscriptionStatus,
  type StripeCheckoutSession,
  type StripeCheckoutSessionList,
  type StripeCheckoutSessionsClient,
  type StripeListedSubscription,
  type StripeSubscriptionStatus,
} from '@/src/adapters/shared/stripe-types';
import {
  ApplicationError,
  subscriptionOfferChangedError,
} from '@/src/application/errors';
import type {
  CheckoutSessionInput,
  TrialPaymentMethodSetupSessionInput,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { OperationalAlerts } from '@/src/application/ports/operational-alerts';
import {
  latestCheckoutExpiry,
  MAX_CHECKOUT_OPEN_MS,
  MS_PER_SECOND,
} from '@/src/domain/services';
import type { StripeCallBudget } from './stripe-call-budget';
import { createStripeConsentStateSignature } from './stripe-consent-state';
import {
  DATED_TRIAL_CHECKOUT_VARIANT,
  SESSION_TRIAL_END_METADATA_KEY,
  SUBSCRIPTION_TRIAL_END_METADATA_KEY,
  stripeSeconds,
} from './stripe-dated-trial';
import { callStripeWithRetry } from './stripe-retry';

export const SUBSCRIPTION_LIST_LIMIT = 10;
export const OPEN_CHECKOUT_SESSION_RECONCILE_LIMIT = 10;
// WHY 25×4: a 2026-08-17 read-only test-mode probe measured 436.6 ms median
// for 25 rows. Under the repository third-attempt-success envelope, four pages
// plus the existing primary-and-ten-rung fallback budget 20.289 s of the
// pricing route's 30 s maxDuration. BUG-343's subscription re-check adds one
// listing to it: a 2026-10-14 test-mode probe measured 104.9 ms median (6
// samples), 3×104.9 + 300 = 614.7 ms at third-attempt success, so 20.904 s.
// This is a planning bound, not a timeout. It counts neither the exit's
// reconcile listing nor its expires (BUG-343 option 9); no probe has timed
// them.
export const CHECKOUT_SESSION_TAIL_SCAN_PAGE_SIZE = 25;
export const CHECKOUT_SESSION_TAIL_SCAN_PAGE_LIMIT = 4;
// WHY 10: after the bounded tail scan, this caps fallback/race recovery creates;
// each rung is cached create + live retrieve. The 2026-08-14 test-mode probe
// measured 120.5 ms and 99.2 ms medians (5 samples each). At the repository
// retry envelope, a third-attempt success for both calls is 3×120.5 + 300 +
// 3×99.2 + 300 = 1,259.1 ms/rung. Primary + 10 recoveries budgets 13.850 s;
// 11 would budget 15.109 s. This is a healthy-service planning cap, not a
// request timeout or the retained-chain capacity of the exact-match path.
export const SUBSCRIPTION_CHECKOUT_REPLAY_TRAVERSAL_LIMIT = 10;
// WHY 10: strict retrieval makes each retained setup replay rung cached create +
// live retrieve. The 2026-08-14 setup-mode probe measured 120.5 ms create and
// 99.2 ms retrieve medians (5 samples each). At third-attempt success, one rung
// budgets 3×120.5 + 300 + 3×99.2 + 300 = 1,259.1 ms; primary + 10 recoveries
// budgets 13.850 s, below half the app layout's 30 s maxDuration. This is a
// healthy-service planning cap, not a request timeout.
export const TRIAL_SETUP_SESSION_REPLAY_TRAVERSAL_LIMIT = 10;

const SUBSCRIPTION_CHECKOUT_REPLAY_ERROR_LOG_DEPTH = 5;

type CheckoutSessionLiveRetrievalPolicy =
  | 'fallback-to-created'
  | 'require-verified-status';

const BLOCKING_SUBSCRIPTION_STATUSES = new Set<StripeSubscriptionStatus>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'incomplete',
  'paused',
]);
const STRIPE_IDEMPOTENCY_PARAMETER_MISMATCH_ERROR_TYPES = new Set([
  'idempotency_error',
]);
const STRIPE_IDEMPOTENCY_PARAMETER_MISMATCH_MESSAGE_PATTERNS = [
  'same parameters',
  'does not match',
  "doesn't match",
  'idempotency-key is re-used',
] as const;
const CHECKOUT_SESSION_VARIANT_METADATA_KEY = 'checkout_variant';
const STANDARD_CHECKOUT_SESSION_VARIANT = 'standard';

// DEBT-414 F15: the consent text itself may exceed Stripe's 500-character
// metadata values, so the Session carries its SHA-256; the webhook rebuilds
// the text from the disclosure registry and verifies the hash. A trial's text
// names the exact end, so the Session carries that too (F19b).
function checkoutRenewalMetadata(
  input: CheckoutSessionInput,
): Record<string, string> {
  return {
    [CHECKOUT_SESSION_VARIANT_METADATA_KEY]:
      getRequestedCheckoutSessionVariant(input),
    renewal_user_id: input.userId,
    renewal_plan: input.plan,
    renewal_amount_cents: String(input.amountCents),
    renewal_currency: input.currency,
    renewal_frequency: input.frequency,
    renewal_disclosure_hash: createHash('sha256')
      .update(input.disclosureSnapshot, 'utf8')
      .digest('hex'),
    renewal_disclosure_version: input.disclosureVersion,
    renewal_terms_version: input.termsVersion,
    renewal_terms_hash: input.termsHash,
    renewal_cancellation_method: input.cancellationMethod,
    ...(input.trialEndsAt
      ? {
          [SESSION_TRIAL_END_METADATA_KEY]: String(
            stripeSeconds(input.trialEndsAt),
          ),
        }
      : {}),
  };
}

function checkoutRenewalMetadataMatches(
  session: StripeCheckoutSession,
  input: CheckoutSessionInput,
): boolean {
  const expected = checkoutRenewalMetadata(input);
  return Object.entries(expected).every(
    ([key, value]) => session.metadata?.[key] === value,
  );
}

// BUG-385: every Session the app opens offers only cards (card wallets ride
// on `card`). A Session that offers more, such as one opened before that
// change or by an older deployment, is never handed back or reused.
const CHECKOUT_PAYMENT_METHOD_TYPES: readonly CheckoutPaymentMethodType[] = [
  'card',
];

function offersOnlyCheckoutPaymentMethods(
  session: StripeCheckoutSession,
): boolean {
  const offered = session.payment_method_types;
  return (
    offered !== undefined &&
    offered.length === CHECKOUT_PAYMENT_METHOD_TYPES.length &&
    CHECKOUT_PAYMENT_METHOD_TYPES.every((type) => offered.includes(type))
  );
}

// Every Session this adapter creates names the card-only allow-list, so a
// live one that offers more means Stripe did not honor it. Creating another
// would not help: the checkout refuses and says why.
function refuseIfCreatedSessionOffersMoreThanCards({
  session,
  input,
  logger,
  nowMs,
}: {
  session: StripeCheckoutSession;
  input: CheckoutSessionInput;
  logger: Logger;
  nowMs: () => number;
}): void {
  if (
    isSessionInactive(session, nowMs) ||
    offersOnlyCheckoutPaymentMethods(session)
  ) {
    return;
  }
  logger.error(
    {
      userId: input.userId,
      externalCustomerId: input.externalCustomerId,
      sessionId: session.id,
      paymentMethodTypes: session.payment_method_types ?? null,
    },
    'Stripe offered more than cards on a Checkout Session created with a card-only allow-list',
  );
  throw new ApplicationError(
    'STRIPE_ERROR',
    'Stripe Checkout Session offers more than cards',
  );
}

function hasCheckoutRenewalMetadata(session: StripeCheckoutSession): boolean {
  const metadata = session.metadata;
  if (!metadata) return false;
  return [
    CHECKOUT_SESSION_VARIANT_METADATA_KEY,
    'renewal_user_id',
    'renewal_plan',
    'renewal_amount_cents',
    'renewal_currency',
    'renewal_frequency',
    'renewal_disclosure_hash',
    'renewal_disclosure_version',
    'renewal_terms_version',
    'renewal_terms_hash',
    'renewal_cancellation_method',
  ].every((key) => Boolean(metadata[key]));
}

function hasRecognizedCheckoutSessionStatus(
  session: StripeCheckoutSession,
): boolean {
  return (
    session.status === 'open' ||
    session.status === 'complete' ||
    session.status === 'expired'
  );
}

async function findUniqueNewestMatchingCheckoutSession({
  stripe,
  input,
  logger,
  budget,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<StripeCheckoutSession | null> {
  function logFallback(reason: string, errorName?: string): null {
    logger.warn(
      {
        userId: input.userId,
        externalCustomerId: input.externalCustomerId,
        reason,
        ...(errorName ? { errorName } : {}),
      },
      'Falling back to bounded checkout replay traversal after tail scan was inconclusive',
    );
    return null;
  }

  function selectUnique(
    matchesAtNewestSecond: StripeCheckoutSession[],
  ): StripeCheckoutSession | null {
    if (matchesAtNewestSecond.length === 1) {
      return matchesAtNewestSecond[0] ?? null;
    }
    return logFallback('newest-matching-second-is-ambiguous');
  }

  let startingAfter: string | undefined;
  let previousCreated: number | null = null;
  let newestMatchingCreated: number | null = null;
  const matchesAtNewestSecond: StripeCheckoutSession[] = [];

  for (
    let pageNumber = 1;
    pageNumber <= CHECKOUT_SESSION_TAIL_SCAN_PAGE_LIMIT;
    pageNumber += 1
  ) {
    let page: StripeCheckoutSessionList;
    try {
      page = await callStripeWithRetry({
        operation: 'checkout.sessions.list_replay_tail',
        fn: () =>
          stripe.checkout.sessions.list({
            customer: input.externalCustomerId,
            limit: CHECKOUT_SESSION_TAIL_SCAN_PAGE_SIZE,
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          }),
        logger,
        budget,
      });
    } catch (error) {
      return logFallback(
        'provider-list-failed',
        error instanceof Error ? error.name : 'UnknownError',
      );
    }
    if (typeof page.has_more !== 'boolean') {
      return logFallback('provider-list-has-more-is-missing');
    }

    for (const session of page.data) {
      if (typeof session.created !== 'number') {
        return logFallback('listed-session-created-is-missing');
      }
      if (previousCreated !== null && session.created > previousCreated) {
        return logFallback('provider-list-order-is-invalid');
      }
      previousCreated = session.created;

      if (
        newestMatchingCreated !== null &&
        session.created < newestMatchingCreated
      ) {
        return selectUnique(matchesAtNewestSecond);
      }

      const metadataMatches =
        session.mode === 'subscription' &&
        checkoutRenewalMetadataMatches(session, input);
      if (!metadataMatches) continue;
      if (!hasRecognizedCheckoutSessionStatus(session)) {
        return logFallback('newest-matching-session-status-is-missing');
      }

      if (newestMatchingCreated === null) {
        newestMatchingCreated = session.created;
      }
      if (session.created === newestMatchingCreated) {
        matchesAtNewestSecond.push(session);
      }
    }

    if (page.has_more !== true) {
      return newestMatchingCreated === null
        ? null
        : selectUnique(matchesAtNewestSecond);
    }

    const cursor = page.data.at(-1)?.id;
    if (!cursor) return logFallback('provider-list-cursor-is-missing');
    startingAfter = cursor;
  }

  return logFallback('tail-scan-page-limit-reached');
}

export async function createStripeTrialPaymentMethodSetupSession({
  stripe,
  input,
  logger,
  budget,
  stateSecret,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: TrialPaymentMethodSetupSessionInput;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  stateSecret: string;
}): Promise<{ sessionId: string; url: string }> {
  const metadata = {
    consent_user_id: input.userId,
    consent_customer_id: input.externalCustomerId,
    consent_subscription_id: input.externalSubscriptionId,
    consent_plan: input.plan,
    consent_amount_cents: String(input.amountCents),
    consent_currency: input.currency,
    consent_frequency: input.frequency,
    consent_trial_ends_at: input.trialEndsAt.toISOString(),
    consent_disclosure_version: input.disclosureVersion,
    consent_terms_version: input.termsVersion,
    consent_terms_hash: input.termsHash,
  };
  const params = {
    mode: 'setup',
    currency: input.currency,
    // BUG-310: the flow saves the card the trial renews on, and its consent
    // says "card", so the Session offers only cards (card wallets included).
    // Endive replaced `payment_method_types` with this field, which filters
    // the methods enabled in Stripe's payment-method settings, so card must
    // stay enabled there.
    allowed_payment_method_types: [...CHECKOUT_PAYMENT_METHOD_TYPES],
    consent_collection: { terms_of_service: 'required' },
    // BUG-308: prefills the learner's email without naming a customer; the
    // webhook attaches the card only after verifying ownership.
    customer_email: input.email,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.userId,
    metadata: {
      ...metadata,
      consent_state_signature: createStripeConsentStateSignature(
        metadata,
        stateSecret,
      ),
    },
  } satisfies CheckoutSessionCreateParams;
  const requestFingerprint = checkoutSessionRequestFingerprint(params);
  const primaryIdempotencyKey = `trial_setup_session:${input.userId}:${input.externalSubscriptionId}:${input.disclosureVersion}:${stripeSeconds(input.trialEndsAt)}`;
  const requestRecoveryIdempotencyKey = `trial_setup_session_recovery:${input.userId}:${input.externalSubscriptionId}:request:${requestFingerprint}`;

  async function createSession(idempotencyKey: string) {
    return callStripeWithRetry({
      operation: 'checkout.sessions.create_trial_payment_method_setup',
      fn: () =>
        stripe.checkout.sessions.create(params, {
          idempotencyKey,
        }),
      logger,
      budget,
    });
  }

  async function createWithParameterRecovery(idempotencyKey: string) {
    try {
      return await createSession(idempotencyKey);
    } catch (error) {
      if (
        idempotencyKey === requestRecoveryIdempotencyKey ||
        !isIdempotencyParameterMismatchError(error)
      ) {
        throw error;
      }
      logger.warn(
        {
          userId: input.userId,
          externalSubscriptionId: input.externalSubscriptionId,
          recoveryIdempotencyKey: requestRecoveryIdempotencyKey,
        },
        'Retrying trial setup Session after Stripe idempotency parameter mismatch',
      );
      return createSession(requestRecoveryIdempotencyKey);
    }
  }

  let session = await retrieveLiveCheckoutSessionAfterCreate({
    stripe,
    session: await createWithParameterRecovery(primaryIdempotencyKey),
    logger,
    budget,
    policy: 'require-verified-status',
  });
  for (
    let attempt = 1;
    !session.url || isSessionInactive(session, Date.now);
    attempt += 1
  ) {
    if (attempt > TRIAL_SETUP_SESSION_REPLAY_TRAVERSAL_LIMIT) {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe Checkout Session is expired or inactive',
      );
    }
    const recoveryIdempotencyKey = `trial_setup_session_recovery:${input.userId}:${input.externalSubscriptionId}:${session.id}:attempt:${attempt}:${requestFingerprint}`;
    logger.warn(
      {
        userId: input.userId,
        externalSubscriptionId: input.externalSubscriptionId,
        sessionId: session.id,
        recoveryAttempt: attempt,
      },
      'Replacing an inactive trial setup Checkout Session',
    );
    session = await retrieveLiveCheckoutSessionAfterCreate({
      stripe,
      session: await createSession(recoveryIdempotencyKey),
      logger,
      budget,
      policy: 'require-verified-status',
    });
  }

  return { sessionId: session.id, url: session.url };
}

// A subscription in one of these statuses makes Stripe-side checkout refuse a
// second subscription; BUG-321's sync reads the same set.
export function getBlockingSubscriptionStatus(
  subscription: StripeListedSubscription | undefined,
): StripeSubscriptionStatus | null {
  if (!subscription) return null;
  if (!subscription.status) return null;
  if (!isValidStripeSubscriptionStatus(subscription.status)) {
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe subscription status is invalid',
    );
  }
  if (!BLOCKING_SUBSCRIPTION_STATUSES.has(subscription.status)) return null;
  return subscription.status;
}

function isSessionInactive(
  session: StripeCheckoutSession,
  nowMs: () => number,
): boolean {
  // Any reported status other than 'open' is not reusable, including values
  // this SDK does not know yet and the empty string. A missing status
  // (null/undefined) says nothing about the Session and defers to expiry.
  if (typeof session.status === 'string' && session.status !== 'open') {
    return true;
  }

  if (
    typeof session.expires_at === 'number' &&
    session.expires_at * MS_PER_SECOND <= nowMs()
  ) {
    return true;
  }

  return false;
}

function getStringProp(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  return typeof record[key] === 'string' ? record[key] : null;
}

type EndedCheckoutSession =
  | { status: 'expired' }
  | { status: 'complete'; subscriptionId: string | null };

// BUG-343: Stripe refuses to expire a Session that is not open with a 400
// that has no code and names the status only in its message, and an unknown
// Session with a 404 resource_missing (the contract's twelfth scenario). The
// message is not a contract, so a refused expire is settled by the Session's
// own status. An expired or missing Session can no longer be completed; a
// complete one is reported, and the caller's subscription re-check decides.
async function expireCheckoutSession({
  stripe,
  sessionId,
  logger,
  budget,
}: {
  stripe: StripeCheckoutSessionsClient;
  sessionId: string;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<EndedCheckoutSession> {
  try {
    await callStripeWithRetry({
      operation: 'checkout.sessions.expire',
      // No key of the adapter's own. Stripe replays the answer it saved
      // under a key, server errors included, so a key fixed per Session would
      // repeat one failed expire on every later request for as long as Stripe
      // keeps it. The SDK keys each call afresh and shares that key only with
      // the call's own transport retry. An expire is safe to repeat: Stripe
      // refuses a Session that is no longer open, and the read below settles
      // what it became.
      fn: () => stripe.checkout.sessions.expire(sessionId),
      logger,
      budget,
    });
    return { status: 'expired' };
  } catch (error) {
    if (getStringProp(error, 'code') === 'resource_missing') {
      logger.info(
        { sessionId, status: 'missing' },
        'Checkout session had already ended when it was expired',
      );
      return { status: 'expired' };
    }
    let session: StripeCheckoutSession;
    try {
      session = await callStripeWithRetry({
        operation: 'checkout.sessions.retrieve',
        fn: () => stripe.checkout.sessions.retrieve(sessionId),
        logger,
        budget,
      });
    } catch {
      // The read only settles the refused expire; the expire's own error is
      // the one to report.
      throw error;
    }
    const { status } = session;
    if (status === 'expired' || status === 'complete') {
      logger.info(
        { sessionId, status },
        'Checkout session had already ended when it was expired',
      );
      if (status === 'expired') return { status: 'expired' };
      const { subscription } = session;
      return {
        status: 'complete',
        subscriptionId:
          typeof subscription === 'string'
            ? subscription
            : (subscription?.id ?? null),
      };
    }
    throw error;
  }
}

function isIdempotencyParameterMismatchError(error: unknown): boolean {
  const errorTypes = [
    getStringProp(error, 'type'),
    getStringProp(error, 'rawType'),
  ];
  if (
    !errorTypes.some(
      (type) =>
        type && STRIPE_IDEMPOTENCY_PARAMETER_MISMATCH_ERROR_TYPES.has(type),
    )
  ) {
    return false;
  }

  const message = getStringProp(error, 'message')?.toLowerCase();
  if (!message) return true;

  return STRIPE_IDEMPOTENCY_PARAMETER_MISMATCH_MESSAGE_PATTERNS.some(
    (pattern) => message.includes(pattern),
  );
}

function getRequestedCheckoutSessionVariant(
  input: CheckoutSessionInput,
): string {
  return input.trialEndsAt === undefined
    ? STANDARD_CHECKOUT_SESSION_VARIANT
    : DATED_TRIAL_CHECKOUT_VARIANT;
}

function getRetrievedCheckoutSessionVariant(
  session: StripeCheckoutSession,
): string {
  const persistedVariant =
    session.metadata?.[CHECKOUT_SESSION_VARIANT_METADATA_KEY];
  if (persistedVariant) return persistedVariant;

  if (session.payment_method_collection === 'if_required') {
    return 'trial:unknown';
  }

  return STANDARD_CHECKOUT_SESSION_VARIANT;
}

function trialIdempotencyKeySuffix(input: CheckoutSessionInput): string {
  return input.trialEndsAt ? `:trial:${stripeSeconds(input.trialEndsAt)}` : '';
}

function fallbackCheckoutSessionIdempotencyKey(
  input: CheckoutSessionInput,
): string {
  return `checkout_session:${input.userId}:${input.plan}${trialIdempotencyKeySuffix(input)}`;
}

function stableJsonStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${stableJsonStringify(record[key])}`,
      )
      .join(',')}}`;
  }

  return JSON.stringify(value) ?? 'undefined';
}

function checkoutSessionRequestFingerprint(
  params: CheckoutSessionCreateParams,
): string {
  return createHash('sha256')
    .update(stableJsonStringify(params))
    .digest('hex')
    .slice(0, 16);
}

function requestRecoveryCheckoutSessionIdempotencyKey(
  input: CheckoutSessionInput,
  params: CheckoutSessionCreateParams,
): string {
  return `checkout_session_recovery:${input.userId}:${input.plan}:request:${checkoutSessionRequestFingerprint(params)}${trialIdempotencyKeySuffix(input)}`;
}

function recoveryCheckoutSessionIdempotencyKey(
  input: CheckoutSessionInput,
  sessionId: string,
): string {
  return `checkout_session_recovery:${input.userId}:${input.plan}:${sessionId}${trialIdempotencyKeySuffix(input)}`;
}

function withoutDuplicateCheckoutSessions(
  sessions: StripeCheckoutSession[],
): StripeCheckoutSession[] {
  const byId = new Map<string, StripeCheckoutSession>();
  for (const session of sessions) {
    if (!byId.has(session.id)) {
      byId.set(session.id, session);
    }
  }

  return Array.from(byId.values());
}

function getCanonicalOpenCheckoutSession(
  sessions: StripeCheckoutSession[],
): StripeCheckoutSession | null {
  const [firstSession, ...remainingSessions] = sessions;
  if (!firstSession) return null;

  return remainingSessions.reduce((canonical, session) => {
    const canonicalCreated = canonical.created;
    const sessionCreated = session.created;

    if (
      typeof sessionCreated === 'number' &&
      typeof canonicalCreated === 'number'
    ) {
      if (sessionCreated > canonicalCreated) return session;
      if (sessionCreated < canonicalCreated) return canonical;
      return session.id > canonical.id ? session : canonical;
    }

    if (
      typeof sessionCreated === 'number' &&
      typeof canonicalCreated !== 'number'
    ) {
      return session;
    }

    return canonical;
  }, firstSession);
}

async function expireSupersededCheckoutSession({
  stripe,
  sessionId,
  logger,
  budget,
}: {
  stripe: StripeCheckoutSessionsClient;
  sessionId: string;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<void> {
  try {
    await expireCheckoutSession({ stripe, sessionId, logger, budget });
  } catch (error) {
    logger.error(
      {
        sessionId,
        error: projectSafeErrorDiagnostics(error),
      },
      'Failed to expire superseded checkout session',
    );
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Failed to reconcile open checkout sessions',
    );
  }
}

// Two tabs can each create a Session, for different plans, before either sees
// the other, and a request that fails after its create leaves its Session
// open beside an earlier one (BUG-343). So for the Session a request holds,
// the one it created or the open one it found, list the customer's open
// Sessions (up to OPEN_CHECKOUT_SESSION_RECONCILE_LIMIT), keep the newest
// still-active one that carries renewal metadata, the held Session or a listed
// one, and expire the other active ones, those without that metadata included.
// Sessions this request already expired or set aside are skipped. No database
// lock is held across these Stripe calls, on purpose (BUG-245). Stripe
// documents its Dashboard setting "limit customers to one subscription" as a
// redirect, when Checkout loads, for a customer who already holds an active
// subscription; it describes no check at completion, and in TEST mode on
// 2026-10-14 a second Session loaded and completed for a customer with an
// active subscription (BUG-343). This repository neither sets nor checks it.
async function reconcileOpenCheckoutSessions({
  stripe,
  input,
  heldSession,
  logger,
  budget,
  nowMs,
  ignoredSessionIds,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  heldSession: StripeCheckoutSession;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  nowMs: () => number;
  ignoredSessionIds: ReadonlySet<string>;
}): Promise<StripeCheckoutSession> {
  const listed = await callStripeWithRetry({
    operation: 'checkout.sessions.list',
    fn: () =>
      stripe.checkout.sessions.list({
        customer: input.externalCustomerId,
        status: 'open',
        limit: OPEN_CHECKOUT_SESSION_RECONCILE_LIMIT,
      }),
    logger,
    budget,
  });

  const reconciliationNowMs = nowMs();
  const isInactiveAtReconciliation = (session: StripeCheckoutSession) =>
    isSessionInactive(session, () => reconciliationNowMs);
  // A Session without renewal metadata, or one that offers more than cards,
  // is never handed back; it is expired with the superseded ones.
  const isCompatible = (session: StripeCheckoutSession) =>
    hasCheckoutRenewalMetadata(session) &&
    offersOnlyCheckoutPaymentMethods(session);
  const listedActiveCandidates = listed.data.filter(
    (session) =>
      !ignoredSessionIds.has(session.id) &&
      session.id !== heldSession.id &&
      isCompatible(session) &&
      !isInactiveAtReconciliation(session),
  );
  const incompatibleListedActiveCandidates = listed.data.filter(
    (session) =>
      !ignoredSessionIds.has(session.id) &&
      session.id !== heldSession.id &&
      !isCompatible(session) &&
      !isInactiveAtReconciliation(session),
  );
  // The held Session stays a candidate even when this listing omits it: it
  // may have completed, and then the others must still be expired. If another
  // request expired it meanwhile, this request expires the Session that one
  // kept and hands back a link that no longer completes; both buyers start
  // again, and no two pages stay open (BUG-343).
  const candidates = withoutDuplicateCheckoutSessions(
    isInactiveAtReconciliation(heldSession)
      ? listedActiveCandidates
      : [heldSession, ...listedActiveCandidates],
  );
  const canonicalSession = getCanonicalOpenCheckoutSession(candidates);
  if (!canonicalSession) {
    // The held Session expired by the clock during this request and no other
    // is open, so there is no live page to hand back. The buyer starts again.
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe Checkout Session is expired or inactive',
    );
  }

  const supersededSessions = withoutDuplicateCheckoutSessions([
    ...candidates.filter((session) => session.id !== canonicalSession.id),
    ...incompatibleListedActiveCandidates,
  ]);

  await Promise.all(
    supersededSessions.map((session) =>
      expireSupersededCheckoutSession({
        stripe,
        sessionId: session.id,
        logger,
        budget,
      }),
    ),
  );

  return canonicalSession;
}

function mergeCheckoutSessionSnapshot({
  createdSession,
  retrievedSession,
}: {
  createdSession: StripeCheckoutSession;
  retrievedSession: StripeCheckoutSession;
}): StripeCheckoutSession {
  return {
    ...createdSession,
    ...retrievedSession,
    id: retrievedSession.id ?? createdSession.id,
    url: retrievedSession.url ?? createdSession.url,
    created: retrievedSession.created ?? createdSession.created,
    status: retrievedSession.status ?? createdSession.status,
    expires_at: retrievedSession.expires_at ?? createdSession.expires_at,
  };
}

async function retrieveLiveCheckoutSessionAfterCreate({
  stripe,
  session,
  logger,
  budget,
  policy,
}: {
  stripe: StripeCheckoutSessionsClient;
  session: StripeCheckoutSession;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  policy: CheckoutSessionLiveRetrievalPolicy;
}): Promise<StripeCheckoutSession> {
  let retrievedSession: StripeCheckoutSession;
  try {
    retrievedSession = await callStripeWithRetry({
      operation: 'checkout.sessions.retrieve',
      fn: () => stripe.checkout.sessions.retrieve(session.id),
      logger,
      budget,
    });
  } catch (error) {
    if (policy === 'require-verified-status') {
      throw error;
    }
    logger.warn(
      {
        sessionId: session.id,
        error: projectSafeErrorDiagnostics(error),
      },
      'Falling back to created checkout session snapshot after live retrieval failed',
    );
    return session;
  }

  if (retrievedSession.id !== session.id) {
    if (policy === 'require-verified-status') {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe Checkout Session live retrieval returned a mismatched id',
      );
    }
    logger.warn(
      {
        createdSessionId: session.id,
        retrievedSessionId: retrievedSession.id,
      },
      'Ignoring checkout session retrieval result with mismatched id',
    );
    return session;
  }

  if (
    policy === 'require-verified-status' &&
    (retrievedSession.status === undefined || retrievedSession.status === null)
  ) {
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe Checkout Session live status is missing',
    );
  }

  return mergeCheckoutSessionSnapshot({
    createdSession: session,
    retrievedSession,
  });
}

type BlockingSubscription = {
  subscription: StripeListedSubscription;
  status: StripeSubscriptionStatus;
};

async function listBlockingSubscriptions({
  stripe,
  input,
  logger,
  budget,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<BlockingSubscription[]> {
  const subscriptions = await callStripeWithRetry({
    operation: 'subscriptions.list',
    fn: () =>
      stripe.subscriptions.list({
        customer: input.externalCustomerId,
        status: 'all',
        limit: SUBSCRIPTION_LIST_LIMIT,
      }),
    logger,
    budget,
  });
  const blocking: BlockingSubscription[] = [];
  for (const subscription of subscriptions.data) {
    const status = getBlockingSubscriptionStatus(subscription);
    if (status) blocking.push({ subscription, status });
  }
  return blocking;
}

// BUG-343: the subscription check runs before any Session is handled. A
// Checkout another tab completes after it leaves this request holding a
// second completable Session, whether it reuses, replaces or creates one. So
// the check runs again just before a Session is handed back: if a
// subscription appeared, that Session is expired and the request refused. A
// completion Stripe confirms after this check is not closed here. It costs
// one more listing on every checkout that hands back a Session, and an
// expire and a retrieve only when a subscription appeared.
async function refuseIfSubscriptionAppeared({
  stripe,
  input,
  session,
  logger,
  budget,
  operationalAlerts,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  session: StripeCheckoutSession;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  operationalAlerts: Pick<OperationalAlerts, 'raise'>;
}): Promise<void> {
  let blocking: BlockingSubscription[];
  try {
    blocking = await listBlockingSubscriptions({
      stripe,
      input,
      logger,
      budget,
    });
  } catch (error) {
    logger.error(
      {
        userId: input.userId,
        externalCustomerId: input.externalCustomerId,
        sessionId: session.id,
        error: projectSafeErrorDiagnostics(error),
      },
      'Failed to re-check subscriptions before handing back a checkout session',
    );
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Failed to re-check subscriptions before handing back a checkout session',
    );
  }
  const [first] = blocking;
  if (!first) return;

  const context = {
    userId: input.userId,
    externalCustomerId: input.externalCustomerId,
    sessionId: session.id,
    externalSubscriptionId: first.subscription.id ?? null,
    subscriptionStatus: first.status,
  };
  try {
    const ended = await expireCheckoutSession({
      stripe,
      sessionId: session.id,
      logger,
      budget,
    });
    if (ended.status === 'expired') {
      logger.warn(
        context,
        'A subscription appeared during checkout; expired the checkout session',
      );
    } else if (
      blocking.some(
        ({ subscription }) => subscription.id !== ended.subscriptionId,
      )
    ) {
      // The Session's own Subscription is not the only live one.
      logger.error(
        { ...context, sessionSubscriptionId: ended.subscriptionId },
        'Checkout session completed while another live subscription existed',
      );
      await operationalAlerts.raise({
        kind: 'stripe_duplicate_subscription',
        count: 1,
      });
    } else {
      logger.warn(
        { ...context, sessionSubscriptionId: ended.subscriptionId },
        'Checkout session completed during the subscription re-check',
      );
    }
  } catch (error) {
    logger.error(
      {
        ...context,
        error: projectSafeErrorDiagnostics(error),
      },
      'Failed to expire checkout session after a subscription appeared',
    );
  }
  throw new ApplicationError(
    'ALREADY_SUBSCRIBED',
    'Subscription already exists for this customer',
  );
}

// DEBT-414 F19b: a trial starts, at the latest, about when its page expires.
// So a page for an exact trial end is created only while a page open for a
// day would still leave seven full days before that end.
function refuseIfTrialEndIsTooClose(
  input: CheckoutSessionInput,
  nowMs: () => number,
): void {
  if (
    input.trialEndsAt &&
    nowMs() + MAX_CHECKOUT_OPEN_MS >
      latestCheckoutExpiry(input.trialEndsAt).getTime()
  ) {
    throw subscriptionOfferChangedError();
  }
}

// The offer behind a trial says that without adding a payment method it ends
// with no charge. Stripe charges the customer's default when a Subscription
// names none, so a customer who already has one cannot be sold that offer.
// The app never sets a customer default, so a person must look.
async function refuseTrialIfPaymentMethodIsOnFile({
  stripe,
  input,
  logger,
  budget,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<void> {
  const customer = await callStripeWithRetry({
    operation: 'customers.retrieve',
    fn: () => stripe.customers.retrieve(input.externalCustomerId),
    logger,
    budget,
  });
  if (
    !customer.invoice_settings?.default_payment_method &&
    !customer.default_source
  ) {
    return;
  }
  logger.error(
    {
      userId: input.userId,
      externalCustomerId: input.externalCustomerId,
    },
    'Refused a trial checkout for a customer with a payment method on file',
  );
  throw new ApplicationError(
    'STRIPE_ERROR',
    'Stripe customer already has a default payment method',
  );
}

// Whether a page is the one this buyer accepted: the same terms and, for a
// trial, the same end with a known expiry that still leaves seven full days.
function isAcceptedCheckoutSession(
  session: StripeCheckoutSession,
  input: CheckoutSessionInput,
): boolean {
  if (!checkoutRenewalMetadataMatches(session, input)) return false;
  if (!input.trialEndsAt) return true;
  return (
    typeof session.expires_at === 'number' &&
    session.expires_at * MS_PER_SECOND <=
      latestCheckoutExpiry(input.trialEndsAt).getTime()
  );
}

// BUG-343 option 9: the one exit for every subscription Checkout Session
// createStripeCheckoutSession hands back, whether the request created it or
// found it open. Handing back a found Session without looking for others is
// how a customer came to hold two completable pages: a request that failed
// after its create had left its Session open beside an earlier one. So the
// exit keeps the newest open Session and expires the others, checks the
// customer's subscriptions again, and returns that Session's URL. A failed
// listing or expire fails the request. Requests whose listings see the same
// Sessions keep the same one; were each to keep its own, each would expire
// the other's. A request whose buyer accepted other terms than that Session's
// gets no page from it: the Session stays open for its own buyer or tab, and
// this one is shown the current offer again (DEBT-414 F19b).
async function handBackNewestOpenCheckoutSession({
  stripe,
  input,
  session,
  logger,
  budget,
  operationalAlerts,
  nowMs,
  ignoredSessionIds,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  session: StripeCheckoutSession;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  operationalAlerts: Pick<OperationalAlerts, 'raise'>;
  nowMs: () => number;
  ignoredSessionIds: ReadonlySet<string>;
}): Promise<{ url: string }> {
  const newestSession = await reconcileOpenCheckoutSessions({
    stripe,
    input,
    heldSession: session,
    logger,
    budget,
    nowMs,
    ignoredSessionIds,
  });
  await refuseIfSubscriptionAppeared({
    stripe,
    input,
    session: newestSession,
    logger,
    budget,
    operationalAlerts,
  });

  // The last subscription check can take us past the page's expiry.
  if (isSessionInactive(newestSession, nowMs)) {
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe Checkout Session is expired or inactive',
    );
  }
  if (!isAcceptedCheckoutSession(newestSession, input)) {
    logger.warn(
      {
        userId: input.userId,
        externalCustomerId: input.externalCustomerId,
        sessionId: newestSession.id,
        plan: input.plan,
      },
      'The newest open checkout session is not for the offer this buyer accepted',
    );
    throw subscriptionOfferChangedError();
  }
  if (!newestSession.url) {
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe Checkout Session URL is missing',
    );
  }

  return { url: newestSession.url };
}

// Stripe returns at most 100 Sessions a page. The sweep reads every page
// before it expires anything, so the listing's cursor never points at a
// Session it changed. Ten pages is far past any state this app creates; more
// fails the sweep rather than leaving a Session unread.
const OPEN_CHECKOUT_SESSION_SWEEP_PAGE_SIZE = 100;
export const OPEN_CHECKOUT_SESSION_SWEEP_PAGE_LIMIT = 10;

// BUG-343 option 3: once a subscription Checkout completes, any other open
// subscription Session for the customer could still create a second
// subscription until Stripe expires it, 24 hours after creation. The webhook
// ends them, except any created after the completion's event, which belong
// to a later checkout. Each expire is settled by the Session's status; one
// that another tab completed meanwhile is a second subscription, which is
// logged. A failed listing, more pages than the limit, or a Session that
// stays open fails the sweep, so the webhook is retried.
export async function expireOtherOpenSubscriptionCheckoutSessions({
  stripe,
  input,
  logger,
  budget,
  operationalAlerts,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: {
    externalCustomerId: string;
    keepSessionId: string;
    createdBefore?: Date | undefined;
  };
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  operationalAlerts: Pick<OperationalAlerts, 'raise'>;
}): Promise<void> {
  const listContext = {
    externalCustomerId: input.externalCustomerId,
    keptSessionId: input.keepSessionId,
  };
  const open: StripeCheckoutSession[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page === OPEN_CHECKOUT_SESSION_SWEEP_PAGE_LIMIT) {
      logger.error(
        { ...listContext, pageLimit: OPEN_CHECKOUT_SESSION_SWEEP_PAGE_LIMIT },
        'More open checkout sessions than the sweep reads after a completion',
      );
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Too many open checkout sessions to sweep',
      );
    }
    let listed: StripeCheckoutSessionList;
    try {
      listed = await callStripeWithRetry({
        operation: 'checkout.sessions.list',
        fn: () =>
          stripe.checkout.sessions.list({
            customer: input.externalCustomerId,
            status: 'open',
            limit: OPEN_CHECKOUT_SESSION_SWEEP_PAGE_SIZE,
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          }),
        logger,
        budget,
      });
    } catch (error) {
      logger.error(
        {
          ...listContext,
          error: projectSafeErrorDiagnostics(error),
        },
        'Failed to list open checkout sessions after a completion',
      );
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Failed to list open checkout sessions',
      );
    }
    open.push(...listed.data);
    const last = listed.data.at(-1);
    if (!listed.has_more || !last) break;
    startingAfter = last.id;
  }
  const createdBeforeSeconds = input.createdBefore
    ? input.createdBefore.getTime() / MS_PER_SECOND
    : null;
  const others = open.filter(
    (session) =>
      session.id !== input.keepSessionId &&
      session.mode === 'subscription' &&
      (createdBeforeSeconds === null ||
        session.created === undefined ||
        session.created <= createdBeforeSeconds),
  );
  let completedElsewhere = 0;
  try {
    for (const session of others) {
      const context = {
        externalCustomerId: input.externalCustomerId,
        keptSessionId: input.keepSessionId,
        sessionId: session.id,
      };
      let ended: EndedCheckoutSession;
      try {
        ended = await expireCheckoutSession({
          stripe,
          sessionId: session.id,
          logger,
          budget,
        });
      } catch (error) {
        logger.error(
          {
            ...context,
            error: projectSafeErrorDiagnostics(error),
          },
          'Failed to expire another open subscription checkout session',
        );
        throw new ApplicationError(
          'STRIPE_ERROR',
          'Failed to expire another open checkout session',
        );
      }
      if (ended.status === 'complete') {
        completedElsewhere += 1;
        logger.error(
          { ...context, sessionSubscriptionId: ended.subscriptionId },
          'Another subscription Checkout completed for the same customer',
        );
      } else {
        logger.warn(
          context,
          'Expired another open subscription checkout session after a completion',
        );
      }
    }
  } finally {
    // BUG-343 option 5: each is a second subscription, a person's to
    // correct. Raised even when a later Session fails the sweep: the retry
    // lists only open Sessions, so it would never count this one again.
    if (completedElsewhere > 0) {
      await operationalAlerts.raise({
        kind: 'stripe_duplicate_subscription',
        count: completedElsewhere,
      });
    }
  }
}

export async function createStripeCheckoutSession({
  stripe,
  input,
  priceIds,
  logger,
  budget,
  operationalAlerts,
  nowMs = Date.now,
}: {
  stripe: StripeCheckoutSessionsClient;
  input: CheckoutSessionInput;
  priceIds: StripePriceIds;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  operationalAlerts: Pick<OperationalAlerts, 'raise'>;
  nowMs?: (() => number) | undefined;
}): Promise<{ url: string }> {
  const priceId = getStripePriceId(input.plan, priceIds);
  const trialRequested = input.trialEndsAt !== undefined;
  const requestedCheckoutVariant = getRequestedCheckoutSessionVariant(input);
  const [blocking] = await listBlockingSubscriptions({
    stripe,
    input,
    logger,
    budget,
  });
  if (blocking) {
    logger.warn(
      {
        userId: input.userId,
        externalCustomerId: input.externalCustomerId,
        externalSubscriptionId: blocking.subscription.id ?? null,
        subscriptionStatus: blocking.status,
      },
      'Stripe already has a blocking subscription for customer',
    );
    throw new ApplicationError(
      'ALREADY_SUBSCRIBED',
      'Subscription already exists for this customer',
    );
  }

  if (trialRequested) {
    await refuseTrialIfPaymentMethodIsOnFile({ stripe, input, logger, budget });
  }

  const existing = await callStripeWithRetry({
    operation: 'checkout.sessions.list',
    fn: () =>
      stripe.checkout.sessions.list({
        customer: input.externalCustomerId,
        status: 'open',
        limit: 1,
      }),
    logger,
    budget,
  });

  const existingSession = existing.data[0];
  const existingUrl = existingSession?.url;
  let replacementIdempotencyKey: string | null = null;
  const ignoredOpenSessionIdsAfterCreate = new Set<string>();
  if (existingSession && existingUrl) {
    let existingPriceId: string | undefined;
    let existingCheckoutVariant: string | null = null;
    let retrievedSession: StripeCheckoutSession | null = null;
    let shouldExpireExistingSession = false;
    let expireFailureIsFatal = false;
    try {
      const session = await callStripeWithRetry({
        operation: 'checkout.sessions.retrieve',
        fn: () =>
          stripe.checkout.sessions.retrieve(existingSession.id, {
            expand: ['line_items'],
          }),
        logger,
        budget,
      });
      retrievedSession = session;
      existingPriceId = session.line_items?.data?.[0]?.price?.id;
      existingCheckoutVariant = getRetrievedCheckoutSessionVariant(session);
    } catch (error) {
      const errorMessage = projectSafeErrorDiagnostics(error);
      if (trialRequested) {
        replacementIdempotencyKey = recoveryCheckoutSessionIdempotencyKey(
          input,
          existingSession.id,
        );
      }
      logger.warn(
        {
          sessionId: existingSession.id,
          error: errorMessage,
          cause: projectSafeErrorDiagnostics(error),
        },
        'Failed to inspect existing checkout session',
      );
    }

    if (existingPriceId === priceId) {
      const checkoutVariantMatches =
        existingCheckoutVariant === requestedCheckoutVariant;
      const consentEvidenceMatches =
        retrievedSession !== null &&
        checkoutRenewalMetadataMatches(retrievedSession, input);
      const offersOnlyCards =
        retrievedSession !== null &&
        offersOnlyCheckoutPaymentMethods(retrievedSession);

      if (
        checkoutVariantMatches &&
        consentEvidenceMatches &&
        offersOnlyCards &&
        (!retrievedSession || !isSessionInactive(retrievedSession, nowMs))
      ) {
        return handBackNewestOpenCheckoutSession({
          stripe,
          input,
          session: existingSession,
          logger,
          budget,
          operationalAlerts,
          nowMs,
          ignoredSessionIds: ignoredOpenSessionIdsAfterCreate,
        });
      }

      if (retrievedSession && !isSessionInactive(retrievedSession, nowMs)) {
        if (trialRequested) {
          replacementIdempotencyKey = recoveryCheckoutSessionIdempotencyKey(
            input,
            existingSession.id,
          );
        }
        shouldExpireExistingSession = true;
        expireFailureIsFatal = true;
        logger.warn(
          {
            sessionId: existingSession.id,
            existingPriceId,
            requestedPriceId: priceId,
            existingCheckoutVariant,
            requestedCheckoutVariant,
            consentEvidenceMatches,
            offersOnlyCards,
            trialRequested,
          },
          'Expiring existing checkout session to enforce requested checkout terms',
        );
      } else {
        ignoredOpenSessionIdsAfterCreate.add(existingSession.id);
        logger.info(
          {
            sessionId: existingSession.id,
            existingPriceId,
            requestedPriceId: priceId,
            existingCheckoutVariant,
            requestedCheckoutVariant,
            status: retrievedSession?.status ?? null,
            expiresAt: retrievedSession?.expires_at ?? null,
          },
          'Existing checkout session matched price but was already inactive; creating a fresh checkout session',
        );
      }
    } else if (existingPriceId) {
      if (trialRequested) {
        replacementIdempotencyKey = recoveryCheckoutSessionIdempotencyKey(
          input,
          existingSession.id,
        );
      }
      shouldExpireExistingSession = true;
      expireFailureIsFatal = true;
      // Avoid reusing a checkout session for a different plan. If the user
      // changes plans, we expire the old session and create a new one so the
      // Stripe UI matches their selection.
      logger.warn(
        {
          sessionId: existingSession.id,
          existingPriceId,
          requestedPriceId: priceId,
          trialRequested,
        },
        'Expiring mismatched checkout session',
      );
    } else {
      if (trialRequested) {
        replacementIdempotencyKey = recoveryCheckoutSessionIdempotencyKey(
          input,
          existingSession.id,
        );
      }
      shouldExpireExistingSession = true;
      expireFailureIsFatal = false;
      logger.warn(
        {
          sessionId: existingSession.id,
        },
        'Expiring existing checkout session after failed inspection',
      );
    }

    if (shouldExpireExistingSession) {
      try {
        await expireCheckoutSession({
          stripe,
          sessionId: existingSession.id,
          logger,
          budget,
        });
        ignoredOpenSessionIdsAfterCreate.add(existingSession.id);
      } catch (error) {
        const errorMessage = projectSafeErrorDiagnostics(error);
        if (expireFailureIsFatal) {
          logger.error(
            {
              sessionId: existingSession.id,
              existingPriceId,
              requestedPriceId: priceId,
              error: errorMessage,
            },
            'Failed to expire mismatched checkout session',
          );
          throw new ApplicationError(
            'STRIPE_ERROR',
            'Failed to expire existing checkout session',
          );
        }
        logger.warn(
          {
            sessionId: existingSession.id,
            existingPriceId,
            requestedPriceId: priceId,
            error: errorMessage,
          },
          'Failed to expire existing checkout session after failed inspection; continuing with checkout creation',
        );
      }
    }
    if (replacementIdempotencyKey) {
      logger.info(
        {
          sessionId: existingSession.id,
          replacementIdempotencyKey,
          trialRequested,
        },
        'Using replacement idempotency key for fresh checkout session',
      );
    }
  }

  const baseParams = {
    mode: 'subscription',
    customer: input.externalCustomerId,
    line_items: [{ price: priceId, quantity: 1 }],
    allow_promotion_codes: false,
    billing_address_collection: 'auto',
    // BUG-385: only cards, as the add-card Session offers (BUG-310). The
    // hosted invoice pages follow Stripe's payment-method settings instead.
    allowed_payment_method_types: [...CHECKOUT_PAYMENT_METHOD_TYPES],
    consent_collection: { terms_of_service: 'required' },
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.userId,
    metadata: checkoutRenewalMetadata(input),
    subscription_data: {
      metadata: {
        user_id: input.userId,
      },
    },
  } satisfies CheckoutSessionCreateParams;
  const params =
    input.trialEndsAt === undefined
      ? baseParams
      : ({
          ...baseParams,
          payment_method_collection: 'if_required',
          subscription_data: {
            metadata: {
              ...baseParams.subscription_data.metadata,
              [SUBSCRIPTION_TRIAL_END_METADATA_KEY]: String(
                stripeSeconds(input.trialEndsAt),
              ),
            },
            trial_end: stripeSeconds(input.trialEndsAt),
            trial_settings: {
              end_behavior: {
                missing_payment_method: 'cancel',
              },
            },
          },
        } satisfies CheckoutSessionCreateParams);

  async function createSession(
    idempotencyKey: string,
  ): Promise<StripeCheckoutSession> {
    refuseIfTrialEndIsTooClose(input, nowMs);
    return callStripeWithRetry({
      operation: 'checkout.sessions.create',
      fn: () =>
        stripe.checkout.sessions.create(params, {
          idempotencyKey,
        }),
      logger,
      budget,
    });
  }

  const requestRecoveryIdempotencyKey =
    requestRecoveryCheckoutSessionIdempotencyKey(input, params);
  async function createSessionWithIdempotencyParameterRecovery(
    idempotencyKey: string,
  ): Promise<StripeCheckoutSession> {
    try {
      return await createSession(idempotencyKey);
    } catch (error) {
      if (
        idempotencyKey === requestRecoveryIdempotencyKey ||
        !isIdempotencyParameterMismatchError(error)
      ) {
        throw error;
      }

      logger.warn(
        {
          userId: input.userId,
          plan: input.plan,
          idempotencyKey,
          recoveryIdempotencyKey: requestRecoveryIdempotencyKey,
        },
        'Retrying checkout session creation after Stripe idempotency parameter mismatch',
      );

      return createSession(requestRecoveryIdempotencyKey);
    }
  }

  const primaryIdempotencyKey =
    replacementIdempotencyKey ?? fallbackCheckoutSessionIdempotencyKey(input);
  let session = await retrieveLiveCheckoutSessionAfterCreate({
    stripe,
    session: await createSessionWithIdempotencyParameterRecovery(
      primaryIdempotencyKey,
    ),
    logger,
    budget,
    policy: 'fallback-to-created',
  });
  refuseIfCreatedSessionOffersMoreThanCards({ session, input, logger, nowMs });

  // A Session that offers more than cards (BUG-385) is never handed back.
  // It can still be the newest in a replay chain, as after a rollback, so it
  // stays the tail the chain continues from, which keeps the chain from
  // cycling; the post-create sweep then expires it.
  const cannotHandBack = (candidate: StripeCheckoutSession) =>
    isSessionInactive(candidate, nowMs) ||
    !offersOnlyCheckoutPaymentMethods(candidate);
  let sessionIsInactive = cannotHandBack(session);
  if (sessionIsInactive) {
    const newestMatchingSession = await findUniqueNewestMatchingCheckoutSession(
      { stripe, input, logger, budget },
    );
    if (newestMatchingSession) {
      session =
        newestMatchingSession.status === 'open'
          ? await retrieveLiveCheckoutSessionAfterCreate({
              stripe,
              session: newestMatchingSession,
              logger,
              budget,
              policy: 'fallback-to-created',
            })
          : newestMatchingSession;
      sessionIsInactive = cannotHandBack(session);
    }
  }

  for (let attempt = 1; sessionIsInactive; attempt += 1) {
    if (attempt > SUBSCRIPTION_CHECKOUT_REPLAY_TRAVERSAL_LIMIT) {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe Checkout Session is expired or inactive',
      );
    }

    const recoveryIdempotencyKey = recoveryCheckoutSessionIdempotencyKey(
      input,
      session.id,
    );
    const recoveryLogContext = {
      userId: input.userId,
      externalCustomerId: input.externalCustomerId,
      plan: input.plan,
      primaryIdempotencyKey,
      recoveryIdempotencyKey,
      recoveryAttempt: attempt,
      sessionId: session.id,
      status: session.status ?? null,
      expiresAt: session.expires_at ?? null,
    };
    const recoveryLogMessage =
      'Retrying checkout session creation with recovery idempotency key';
    if (attempt >= SUBSCRIPTION_CHECKOUT_REPLAY_ERROR_LOG_DEPTH) {
      logger.error(recoveryLogContext, recoveryLogMessage);
    } else {
      logger.warn(recoveryLogContext, recoveryLogMessage);
    }

    session = await retrieveLiveCheckoutSessionAfterCreate({
      stripe,
      session: await createSessionWithIdempotencyParameterRecovery(
        recoveryIdempotencyKey,
      ),
      logger,
      budget,
      policy: 'fallback-to-created',
    });
    refuseIfCreatedSessionOffersMoreThanCards({
      session,
      input,
      logger,
      nowMs,
    });
    sessionIsInactive = cannotHandBack(session);
  }

  return handBackNewestOpenCheckoutSession({
    stripe,
    input,
    session,
    logger,
    budget,
    operationalAlerts,
    nowMs,
    ignoredSessionIds: ignoredOpenSessionIdsAfterCreate,
  });
}
