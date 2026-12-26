import { toConsumerReference } from '@/src/adapters/shared/consumer-reference';
import { PRUNE_BATCH_LIMIT } from '@/src/adapters/shared/prune-constants';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import {
  SERVER_SPAN_FAMILIES,
  startServerSpan,
} from '@/src/adapters/shared/server-tracing';
import {
  isE2EOwnerMismatchEvent,
  isMissingStripeSubscriptionUserIdError,
} from '@/src/adapters/shared/stripe-subscription-errors';
import {
  ApplicationError,
  isApplicationError,
  isSubscriptionUserMissingError,
} from '@/src/application/errors';
import type { PaymentGateway } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { OperationalAlerts } from '@/src/application/ports/operational-alerts';
import type {
  RenewalConsentRecordRepository,
  RenewalNoticeDeliveryRepository,
  StripeCustomerRepository,
  StripeEventRepository,
  SubscriptionRepository,
  TrialPaymentMethodSetupOperation,
  TrialPaymentMethodSetupOperationRepository,
  TrialPaymentMethodSetupTerminalReason,
  UserRepository,
} from '@/src/application/ports/repositories';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import { persistSubscriptionObservation } from '@/src/application/shared/persist-subscription-observation';
import {
  decideTrialCardSetup,
  mayHaveChargedTrialCard,
} from '@/src/application/shared/trial-card-setup';
import {
  type DispatchRenewalNoticeDeliveryUseCase,
  PruneRenewalConsentsUseCase,
  RecordRenewalConsentUseCase,
  SendRenewalAcknowledgmentUseCase,
} from '@/src/application/use-cases';
import type { RenewalConsentRecord } from '@/src/domain/entities';
import { DAY_MS } from '@/src/domain/services';
import { isEntitledStatus } from '@/src/domain/value-objects';

export type StripeWebhookInput = {
  rawBody: string;
  signature: string;
};

export type StripeWebhookTransaction = {
  stripeEvents: StripeEventRepository;
  subscriptions: SubscriptionRepository;
  stripeCustomers: StripeCustomerRepository;
  trialPaymentMethodSetupOperations: TrialPaymentMethodSetupOperationRepository;
  renewalConsentRecords: RenewalConsentRecordRepository;
  renewalNoticeDeliveries: RenewalNoticeDeliveryRepository;
  users: Pick<UserRepository, 'findById'>;
};

export type StripeWebhookDeps = {
  paymentGateway: PaymentGateway;
  // BUG-343 option 5: a second live subscription is a person's to correct.
  operationalAlerts: Pick<OperationalAlerts, 'raise'>;
  subscriptionVersions: Pick<
    SubscriptionRepository,
    'findObservationVersionByUserId' | 'findExternalSubscriptionIdByUserId'
  >;
  transaction: <T>(
    fn: (tx: StripeWebhookTransaction) => Promise<T>,
  ) => Promise<T>;
  logger: Logger;
  now: () => Date;
  appUrl: string;
  sha256Hasher: Sha256Hasher;
  dispatchRenewalNoticeDelivery: Pick<
    DispatchRenewalNoticeDeliveryUseCase,
    'execute'
  >;
};

type StripeWebhookEvent = Awaited<
  ReturnType<PaymentGateway['processWebhookEvent']>
>;
type StripeSubscriptionUpdate = NonNullable<
  StripeWebhookEvent['subscriptionUpdate']
>;
type InitialSubscriptionConsent = NonNullable<
  StripeWebhookEvent['initialSubscriptionConsent']
>;
type TrialPaymentMethodSetupCompletion = NonNullable<
  StripeWebhookEvent['trialPaymentMethodSetupCompletion']
>;
type TrialPaymentMethodSetupExpiration = NonNullable<
  StripeWebhookEvent['trialPaymentMethodSetupExpiration']
>;

// One reading of the event: the subscription Stripe held at that moment and
// the consent evidence judged against it.
type SubscriptionWebhookReading = {
  update: StripeSubscriptionUpdate;
  consent: InitialSubscriptionConsent | undefined;
  hasUnusableTrialConsent: boolean;
};

class StripeWebhookAlreadyProcessed extends Error {}

// Provider-event lifecycle policies are intentionally distinct:
// - Processed Stripe events are webhook-pruned after 90 days.
// - Unresolved Stripe events are retained until successful replay or operator
//   resolution; age alone never makes them eligible for pruning.
// - Handled Clerk events are retained; automatic pruning remains parked behind
//   its production census/impact trigger.
// - The inline user.deleted path owns immediate customer cleanup, while the
//   daily drain owns retries and fallback.
const PROCESSED_STRIPE_EVENTS_RETENTION_MS = 90 * DAY_MS;
const TRIAL_PAYMENT_METHOD_SETUP_CLAIM_LEASE_MS = 5 * 60 * 1000;

async function queueRenewalAcknowledgment(input: {
  deps: StripeWebhookDeps;
  transaction: StripeWebhookTransaction;
  consent: RenewalConsentRecord;
}): Promise<string> {
  const userId = input.consent.userId;
  if (!userId) {
    throw new ApplicationError(
      'CONFLICT',
      'Initial renewal consent is missing its local user',
    );
  }
  const user = await input.transaction.users.findById(userId);
  if (!user) {
    throw new ApplicationError(
      'NOT_FOUND',
      'Renewal acknowledgment recipient not found',
    );
  }
  const delivery = await new SendRenewalAcknowledgmentUseCase(
    input.transaction.renewalNoticeDeliveries,
    input.deps.sha256Hasher,
    input.deps.appUrl,
  ).execute({ consent: input.consent, destination: user.email });
  return delivery.id;
}

async function dispatchRenewalAcknowledgment(
  deps: StripeWebhookDeps,
  eventId: string,
  deliveryId: string,
): Promise<void> {
  try {
    await deps.dispatchRenewalNoticeDelivery.execute({ deliveryId });
  } catch (error) {
    deps.logger.error(
      { eventId, error: projectSafeErrorDiagnostics(error) },
      'Renewal acknowledgment dispatch failed',
    );
  }
}

function setupSnapshotMatches(
  operation: TrialPaymentMethodSetupOperation,
  completion:
    | TrialPaymentMethodSetupCompletion
    | TrialPaymentMethodSetupExpiration,
): boolean {
  return (
    operation.sessionId === completion.sessionId &&
    operation.userId === completion.userId &&
    operation.stripeCustomerId === completion.externalCustomerId &&
    operation.stripeSubscriptionId === completion.externalSubscriptionId &&
    operation.plan === completion.plan &&
    operation.amountCents === completion.amountCents &&
    operation.currency === completion.currency &&
    operation.frequency === completion.frequency &&
    operation.trialEndsAt.getTime() === completion.trialEndsAt.getTime() &&
    operation.disclosureVersion === completion.disclosureVersion &&
    operation.termsVersion === completion.termsVersion &&
    operation.termsHash === completion.termsHash
  );
}

async function processTrialPaymentMethodSetupExpiration(
  deps: StripeWebhookDeps,
  event: StripeWebhookEvent,
  expiration: TrialPaymentMethodSetupExpiration,
): Promise<void> {
  await deps.transaction(
    async ({ stripeEvents, trialPaymentMethodSetupOperations }) => {
      await stripeEvents.claim(event.eventId, event.type);
      const eventState = await stripeEvents.lock(event.eventId);
      if (isSuccessfullyProcessed(eventState)) return;

      const operation = await trialPaymentMethodSetupOperations.findBySessionId(
        expiration.sessionId,
      );
      if (!operation || !setupSnapshotMatches(operation, expiration)) {
        throw new ApplicationError(
          'CONFLICT',
          'Expired trial payment-method setup does not match its pending operation',
        );
      }
      const markedExpired = await trialPaymentMethodSetupOperations.markExpired(
        {
          sessionId: expiration.sessionId,
          expiredAt: expiration.expiredAt,
        },
      );
      if (!markedExpired) {
        deps.logger.warn(
          {
            eventId: event.eventId,
            sessionId: expiration.sessionId,
            operationStatus: operation.status,
          },
          'Trial payment-method setup expiration did not transition the operation',
        );
      }
      await stripeEvents.markProcessed(event.eventId);
    },
  );
}

// Records the refusal before it removes the card. The other way round, a stop
// in between left a card gone but not refused, and a later delivery recorded
// consent for it once the learner had undone a cancellation.
async function endTrialPaymentMethodSetup(
  deps: StripeWebhookDeps,
  input: {
    event: StripeWebhookEvent;
    completion: TrialPaymentMethodSetupCompletion;
    claimId: string;
    reason: TrialPaymentMethodSetupTerminalReason;
    savedEarlier: boolean;
  },
): Promise<void> {
  await deps.transaction(async ({ trialPaymentMethodSetupOperations }) => {
    await trialPaymentMethodSetupOperations.markTerminal({
      sessionId: input.completion.sessionId,
      claimId: input.claimId,
      reason: input.reason,
      terminalAt: deps.now(),
    });
  });
  await removeRefusedTrialCard(deps, input);
}

// The second half of a refusal already on record. The event stays unprocessed
// until the card is gone, so Stripe's next delivery finishes it. The alert goes
// first: a stop after it repeats it, and a stop before it cannot lose it.
async function removeRefusedTrialCard(
  deps: StripeWebhookDeps,
  {
    event,
    completion,
    savedEarlier,
  }: {
    event: StripeWebhookEvent;
    completion: TrialPaymentMethodSetupCompletion;
    savedEarlier: boolean;
  },
): Promise<void> {
  const {
    sessionId,
    externalSubscriptionId,
    externalCustomerId,
    stripePaymentMethodId: externalPaymentMethodId,
  } = completion;
  const subscription = await deps.paymentGateway.readTrialCardSubscription({
    externalSubscriptionId,
  });
  if (
    mayHaveChargedTrialCard({
      subscription,
      externalPaymentMethodId,
      savedEarlier,
    })
  ) {
    deps.logger.error(
      {
        eventId: event.eventId,
        sessionId,
        externalSubscriptionId,
        subscriptionStatus: subscription.status,
      },
      'A refused trial card may already have been charged without its consent on record',
    );
    await raiseUnusableTrialConsent(deps);
  }
  await deps.paymentGateway.detachTrialPaymentMethod({
    sessionId,
    externalPaymentMethodId,
    externalCustomerId,
    externalSubscriptionId,
  });
  await deps.transaction(async ({ stripeEvents }) => {
    await stripeEvents.markProcessed(event.eventId);
  });
}

// BUG-364: why the card cannot stay on the trial the Session adds it to, as
// our own rows have it, or null when it can. The claim and the transaction
// that records consent ask the same question, so a subscription changed while
// Stripe is called is caught too.
async function checkSetupSubscription(
  {
    subscriptions,
    stripeCustomers,
  }: Pick<StripeWebhookTransaction, 'subscriptions' | 'stripeCustomers'>,
  completion: TrialPaymentMethodSetupCompletion,
): Promise<
  | { endReason: TrialPaymentMethodSetupTerminalReason }
  | { endReason: null; storedPlan: TrialPaymentMethodSetupCompletion['plan'] }
> {
  const [subscription, externalSubscriptionId, customer] = await Promise.all([
    subscriptions.findByUserId(completion.userId),
    subscriptions.findExternalSubscriptionIdByUserId(completion.userId),
    stripeCustomers.findByUserId(completion.userId),
  ]);
  if (
    subscription === null ||
    externalSubscriptionId !== completion.externalSubscriptionId ||
    customer?.stripeCustomerId !== completion.externalCustomerId
  ) {
    return { endReason: 'billing_ownership_mismatch' };
  }
  if (!isEntitledStatus(subscription.status)) {
    return { endReason: 'subscription_inactive' };
  }
  // DEBT-414 F19b: once the trial has converted, only a card saved in time can
  // still be recorded, which Stripe's own state decides.
  const storedPlan = subscription.plan;
  if (subscription.status !== 'inTrial') return { endReason: null, storedPlan };
  // A Session opened before a portal cancellation can complete after it. Its
  // consent describes a renewal that will not happen.
  if (subscription.cancelAtPeriodEnd) {
    return { endReason: 'trial_cancellation_scheduled' };
  }
  if (
    subscription.currentPeriodEnd.getTime() !== completion.trialEndsAt.getTime()
  ) {
    return { endReason: 'trial_end_changed' };
  }
  return { endReason: null, storedPlan };
}

async function processTrialPaymentMethodSetupWebhook(
  deps: StripeWebhookDeps,
  event: StripeWebhookEvent,
  completion: TrialPaymentMethodSetupCompletion,
): Promise<void> {
  const claimedAt = deps.now();
  const claimId = crypto.randomUUID();
  const claimResult = await deps.transaction(
    async ({
      stripeEvents,
      subscriptions,
      stripeCustomers,
      trialPaymentMethodSetupOperations,
    }) => {
      await stripeEvents.claim(event.eventId, event.type);
      const eventState = await stripeEvents.lock(event.eventId);
      if (isSuccessfullyProcessed(eventState)) return null;

      const operation = await trialPaymentMethodSetupOperations.findBySessionId(
        completion.sessionId,
      );
      if (!operation) {
        throw new ApplicationError(
          'CONFLICT',
          'Trial payment-method setup operation is missing',
        );
      }
      if (!setupSnapshotMatches(operation, completion)) {
        throw new ApplicationError(
          'CONFLICT',
          'Trial payment-method completion does not match its pending consent snapshot',
        );
      }
      if (operation.status === 'completed') {
        if (
          operation.stripePaymentMethodId !== completion.stripePaymentMethodId
        ) {
          throw new ApplicationError(
            'CONFLICT',
            'Completed trial payment-method setup changed payment method',
          );
        }
        await stripeEvents.markProcessed(event.eventId);
        return null;
      }
      // An earlier delivery refused the card and stopped before removing it.
      if (operation.status === 'terminal') return { refused: operation };

      const subscriptionCheck = await checkSetupSubscription(
        { subscriptions, stripeCustomers },
        completion,
      );

      const result = await trialPaymentMethodSetupOperations.claim({
        sessionId: completion.sessionId,
        claimId,
        claimedAt,
        staleBefore: new Date(
          claimedAt.getTime() - TRIAL_PAYMENT_METHOD_SETUP_CLAIM_LEASE_MS,
        ),
      });
      if (!result) {
        throw new ApplicationError(
          'CONFLICT',
          'Trial payment-method setup is already being processed',
        );
      }
      return { claimed: result, ...subscriptionCheck };
    },
  );

  if (!claimResult) return;
  if ('refused' in claimResult) {
    await removeRefusedTrialCard(deps, {
      event,
      completion,
      savedEarlier: claimResult.refused.subscriptionDefaultSetAt !== null,
    });
    return;
  }
  const { claimed } = claimResult;
  const savedEarlier = claimed.subscriptionDefaultSetAt !== null;

  // DEBT-414 F19b: our rows can be behind Stripe, and the card is charged when
  // the trial ends, so Stripe's own state decides before anything is saved.
  const decide = async (
    storedPlan: TrialPaymentMethodSetupCompletion['plan'],
    alreadySet: boolean,
  ) =>
    decideTrialCardSetup({
      subscription: await deps.paymentGateway.readTrialCardSubscription({
        externalSubscriptionId: completion.externalSubscriptionId,
      }),
      externalPaymentMethodId: completion.stripePaymentMethodId,
      acceptedPlan: completion.plan,
      storedPlan,
      acceptedTrialEndsAt: completion.trialEndsAt,
      savedEarlier: alreadySet,
      now: deps.now(),
    });

  const reportPaidPlanMismatch = async () => {
    // Stripe may already have charged this card. Keep the original agreement
    // even if the new plan has also reached our row. Alert before marking the
    // event processed so a crash cannot silently lose the warning.
    deps.logger.error(
      {
        eventId: event.eventId,
        sessionId: completion.sessionId,
        externalSubscriptionId: completion.externalSubscriptionId,
      },
      'The paid plan does not match the saved trial card agreement',
    );
    await raiseUnusableTrialConsent(deps);
  };
  const decision =
    claimResult.endReason ??
    (await decide(claimResult.storedPlan, savedEarlier));
  if (decision === 'paid_plan_mismatch') {
    await reportPaidPlanMismatch();
  } else if (decision !== 'save' && decision !== 'already_saved') {
    // BUG-364 (DEBT-414 F22): no card stays on a trial that will not renew.
    await endTrialPaymentMethodSetup(deps, {
      event,
      completion,
      claimId,
      reason: decision,
      savedEarlier,
    });
    return;
  }

  if (!claimed.paymentMethodAttachedAt) {
    if (decision === 'save') {
      await deps.paymentGateway.attachTrialPaymentMethod({
        sessionId: completion.sessionId,
        externalPaymentMethodId: completion.stripePaymentMethodId,
        externalCustomerId: completion.externalCustomerId,
      });
    }
    await deps.transaction(async ({ trialPaymentMethodSetupOperations }) => {
      await trialPaymentMethodSetupOperations.markPaymentMethodAttached({
        sessionId: completion.sessionId,
        claimId,
        stripePaymentMethodId: completion.stripePaymentMethodId,
        attachedAt: deps.now(),
      });
    });
  } else if (
    claimed.stripePaymentMethodId !== completion.stripePaymentMethodId
  ) {
    throw new ApplicationError(
      'CONFLICT',
      'Recovered trial payment-method setup changed payment method',
    );
  }

  if (!claimed.subscriptionDefaultSetAt) {
    if (decision === 'save') {
      await deps.paymentGateway.setTrialSubscriptionDefaultPaymentMethod({
        sessionId: completion.sessionId,
        externalPaymentMethodId: completion.stripePaymentMethodId,
        externalSubscriptionId: completion.externalSubscriptionId,
      });
    }
    await deps.transaction(async ({ trialPaymentMethodSetupOperations }) => {
      await trialPaymentMethodSetupOperations.markSubscriptionDefaultSet({
        sessionId: completion.sessionId,
        claimId,
        selectedAt: deps.now(),
      });
    });
  }

  const recordConsent = async (
    transaction: StripeWebhookTransaction,
    paidPlanMismatch: boolean,
  ) => {
    const {
      stripeEvents,
      trialPaymentMethodSetupOperations,
      renewalConsentRecords,
    } = transaction;
    // BUG-364: the subscription can change while Stripe is called above, so
    // the transaction that records consent repeats the claim's checks.
    const check = await checkSetupSubscription(transaction, completion);
    if (check.endReason) return { terminalReason: check.endReason } as const;
    if (check.storedPlan !== completion.plan && !paidPlanMismatch) {
      return {
        terminalReason: 'billing_ownership_mismatch',
        changedPlan: check.storedPlan,
      } as const;
    }
    const consent = await new RecordRenewalConsentUseCase(
      renewalConsentRecords,
    ).execute({
      userId: claimed.userId,
      consumerReference: toConsumerReference(claimed.stripeCustomerId),
      externalCustomerId: claimed.stripeCustomerId,
      externalSubscriptionId: claimed.stripeSubscriptionId,
      checkoutSessionId: null,
      setupSessionId: claimed.sessionId,
      applicationSourceId: null,
      plan: claimed.plan,
      amountCents: claimed.amountCents,
      currency: claimed.currency,
      frequency: claimed.frequency,
      // DEBT-414 F19b: the end the accepted text named. The checks above hold
      // the trial to it, and it stays the end once the trial has converted.
      trialEndsAt: claimed.trialEndsAt,
      cancellationDeadline: claimed.trialEndsAt,
      cancellationMethod: claimed.cancellationMethod,
      disclosureSnapshot: claimed.disclosureSnapshot,
      disclosureVersion: claimed.disclosureVersion,
      termsVersion: claimed.termsVersion,
      termsHash: claimed.termsHash,
      consentSource: 'stripe_setup',
      acceptedAt: completion.acceptedAt,
      consentKind: 'initial_offer',
      priorAmountCents: null,
      proposedAmountCents: null,
      effectiveRenewalAt: null,
    });
    const deliveryId = await queueRenewalAcknowledgment({
      deps,
      transaction,
      consent,
    });
    await trialPaymentMethodSetupOperations.markCompleted({
      sessionId: completion.sessionId,
      claimId,
      completedAt: deps.now(),
    });
    await stripeEvents.markProcessed(event.eventId);
    return { terminalReason: null, deliveryId } as const;
  };
  let consentOutcome = await deps.transaction((tx) =>
    recordConsent(tx, decision === 'paid_plan_mismatch'),
  );
  // A subscription update can land while Stripe answers. Check the new plan
  // outside the transaction. Only a confirmed paid conversion at the accepted
  // end can keep its consent, and the write checks ownership again.
  if (
    'changedPlan' in consentOutcome &&
    (await decide(consentOutcome.changedPlan, true)) === 'paid_plan_mismatch'
  ) {
    await reportPaidPlanMismatch();
    consentOutcome = await deps.transaction((tx) => recordConsent(tx, true));
  }
  if (consentOutcome.terminalReason) {
    await endTrialPaymentMethodSetup(deps, {
      event,
      completion,
      claimId,
      reason: consentOutcome.terminalReason,
      // Set by now, on this delivery or an earlier one.
      savedEarlier: true,
    });
    return;
  }
  await dispatchRenewalAcknowledgment(
    deps,
    event.eventId,
    consentOutcome.deliveryId,
  );
}

function isSuccessfullyProcessed(event: {
  processedAt: Date | null;
  error: string | null;
}): boolean {
  return event.processedAt !== null && event.error === null;
}

async function persistFailure(
  deps: StripeWebhookDeps,
  event: StripeWebhookEvent,
  error: unknown,
): Promise<void> {
  const errorData = JSON.stringify(projectSafeErrorDiagnostics(error));

  try {
    await deps.transaction(async ({ stripeEvents }) => {
      await stripeEvents.claim(event.eventId, event.type);
      const current = await stripeEvents.lock(event.eventId);

      if (isSuccessfullyProcessed(current)) {
        return;
      }

      await stripeEvents.markFailed(event.eventId, errorData);
    });
  } catch (persistError) {
    deps.logger.error(
      {
        eventId: event.eventId,
        error: projectSafeErrorDiagnostics(persistError),
      },
      'Failed to persist Stripe webhook failure state',
    );
  }
}

// R30: the first observed termination starts the retention clock, so the
// mark carries the time this webhook observed it. The event's creation time is
// not that time: the processor reads the subscription's current state for
// every event, so an event created before the cancellation can report
// `canceled`, and its time would start the clock early (BUG-386).
async function markCanceledSubscriptionTerminated(
  deps: Pick<StripeWebhookDeps, 'now'>,
  renewalConsentRecords: RenewalConsentRecordRepository,
  subscriptionUpdate: StripeSubscriptionUpdate,
): Promise<void> {
  await renewalConsentRecords.markSubscriptionTerminated({
    externalSubscriptionId: subscriptionUpdate.externalSubscriptionId,
    terminatedAt: deps.now(),
  });
}

async function persistAcknowledgedOutcome(
  deps: StripeWebhookDeps,
  event: StripeWebhookEvent,
  subscriptionUpdate?: StripeSubscriptionUpdate,
): Promise<void> {
  await deps.transaction(async ({ stripeEvents, renewalConsentRecords }) => {
    await stripeEvents.claim(event.eventId, event.type);
    const current = await stripeEvents.lock(event.eventId);

    if (isSuccessfullyProcessed(current)) {
      return;
    }

    if (subscriptionUpdate?.status === 'canceled') {
      await markCanceledSubscriptionTerminated(
        deps,
        renewalConsentRecords,
        subscriptionUpdate,
      );
    }
    await stripeEvents.markProcessed(event.eventId);
  });
}

async function persistInitialSubscriptionConsent(input: {
  repository: RenewalConsentRecordRepository;
  consent: InitialSubscriptionConsent;
  subscriptionUpdate: StripeSubscriptionUpdate;
}): Promise<RenewalConsentRecord> {
  const { consent, subscriptionUpdate } = input;
  if (
    consent.userId !== subscriptionUpdate.userId ||
    consent.externalCustomerId !== subscriptionUpdate.externalCustomerId ||
    consent.externalSubscriptionId !==
      subscriptionUpdate.externalSubscriptionId ||
    consent.plan !== subscriptionUpdate.plan
  ) {
    throw new ApplicationError(
      'CONFLICT',
      'Subscription Checkout consent changed during persistence',
    );
  }

  return new RecordRenewalConsentUseCase(input.repository).execute({
    userId: consent.userId,
    consumerReference: toConsumerReference(consent.externalCustomerId),
    externalCustomerId: consent.externalCustomerId,
    externalSubscriptionId: consent.externalSubscriptionId,
    checkoutSessionId: consent.checkoutSessionId,
    setupSessionId: null,
    applicationSourceId: null,
    plan: consent.plan,
    amountCents: consent.amountCents,
    currency: consent.currency,
    frequency: consent.frequency,
    // The end the accepted text named, however late this report is. A trial
    // sold before offers named one has only the subscription's own dates.
    trialEndsAt:
      consent.trialEndsAt ??
      (subscriptionUpdate.status === 'inTrial'
        ? subscriptionUpdate.currentPeriodEnd
        : null),
    cancellationDeadline:
      consent.trialEndsAt ?? subscriptionUpdate.currentPeriodEnd,
    cancellationMethod: consent.cancellationMethod,
    disclosureSnapshot: consent.disclosureSnapshot,
    disclosureVersion: consent.disclosureVersion,
    termsVersion: consent.termsVersion,
    termsHash: consent.termsHash,
    consentSource: 'stripe_checkout',
    acceptedAt: consent.acceptedAt,
    consentKind: 'initial_offer',
    priorAmountCents: null,
    proposedAmountCents: null,
    effectiveRenewalAt: null,
  });
}

function raiseUnusableTrialConsent(deps: StripeWebhookDeps) {
  return deps.operationalAlerts.raise({
    kind: 'trial_consent_unusable',
    count: 1,
  });
}

async function processSubscriptionWebhook(
  deps: StripeWebhookDeps,
  input: StripeWebhookInput,
  event: StripeWebhookEvent,
  subscriptionUpdate: StripeSubscriptionUpdate,
): Promise<void> {
  let processingError: unknown;
  let hasProcessingError = false;
  let acknowledgmentDeliveryId: string | null = null;
  // Set inside the write transaction; read once it commits.
  const kept: {
    overEntitledCompetitor: StripeSubscriptionUpdate | null;
    storedSubscriptionId: string | null;
    hasUnusableTrialConsent: boolean;
  } = {
    overEntitledCompetitor: null,
    storedSubscriptionId: null,
    hasUnusableTrialConsent: false,
  };
  const discoveredUserId = subscriptionUpdate.userId;
  const readSubscriptionWebhook =
    async (): Promise<SubscriptionWebhookReading> => {
      const refreshedEvent = await deps.paymentGateway.processWebhookEvent(
        input.rawBody,
        input.signature,
      );
      if (
        refreshedEvent.eventId !== event.eventId ||
        refreshedEvent.type !== event.type ||
        !refreshedEvent.subscriptionUpdate
      ) {
        throw new ApplicationError(
          'CONFLICT',
          'Stripe webhook changed during subscription refresh',
        );
      }
      return {
        update: refreshedEvent.subscriptionUpdate,
        consent: refreshedEvent.initialSubscriptionConsent,
        hasUnusableTrialConsent: refreshedEvent.unusableTrialConsent === true,
      };
    };

  try {
    await persistSubscriptionObservation({
      userId: discoveredUserId,
      readVersion: (userId) =>
        deps.subscriptionVersions.findObservationVersionByUserId(userId),
      retrieve: readSubscriptionWebhook,
      getUserId: (reading) => reading.update.userId,
      persist: (
        {
          update: nextSubscriptionUpdate,
          consent: initialConsent,
          hasUnusableTrialConsent,
        },
        expectedVersion,
      ) =>
        deps.transaction(async (transaction) => {
          const {
            stripeEvents,
            subscriptions,
            stripeCustomers,
            renewalConsentRecords,
          } = transaction;
          const claimed = await stripeEvents.claim(event.eventId, event.type);
          if (!claimed) {
            const snapshot = await stripeEvents.peek(event.eventId);
            if (snapshot && isSuccessfullyProcessed(snapshot)) {
              throw new StripeWebhookAlreadyProcessed();
            }
          }

          const current = await stripeEvents.lock(event.eventId);
          if (isSuccessfullyProcessed(current)) {
            throw new StripeWebhookAlreadyProcessed();
          }

          try {
            // Stripe webhook, checkout-success, and reconcile use advisory(user)
            // -> stripe_subscriptions -> stripe_customers. User deletion is the
            // fourth writer and takes the same advisory before its inverse cascade.
            const write = await subscriptions.upsert({
              userId: nextSubscriptionUpdate.userId,
              externalSubscriptionId:
                nextSubscriptionUpdate.externalSubscriptionId,
              plan: nextSubscriptionUpdate.plan,
              status: nextSubscriptionUpdate.status,
              currentPeriodEnd: nextSubscriptionUpdate.currentPeriodEnd,
              cancelAtPeriodEnd: nextSubscriptionUpdate.cancelAtPeriodEnd,
              startedAt: nextSubscriptionUpdate.startedAt,
              billingCycleAnchor: nextSubscriptionUpdate.billingCycleAnchor,
              expectedVersion,
            });
            kept.storedSubscriptionId = write.persisted
              ? nextSubscriptionUpdate.externalSubscriptionId
              : null;
            kept.hasUnusableTrialConsent =
              write.persisted && hasUnusableTrialConsent;
            if (!write.persisted && write.reason === 'version_conflict') {
              return write;
            }
            // BUG-343 option 5: the write guard kept the stored subscription
            // over one that is also entitled, so the user holds two.
            kept.overEntitledCompetitor =
              !write.persisted &&
              write.reason === 'write_guard_rejected' &&
              isEntitledStatus(nextSubscriptionUpdate.status) &&
              nextSubscriptionUpdate.currentPeriodEnd.getTime() >
                deps.now().getTime()
                ? nextSubscriptionUpdate
                : null;

            if (write.persisted) {
              await stripeCustomers.insert(
                nextSubscriptionUpdate.userId,
                nextSubscriptionUpdate.externalCustomerId,
                { conflictStrategy: 'authoritative' },
              );
            }

            if (write.persisted && initialConsent) {
              const consent = await persistInitialSubscriptionConsent({
                repository: renewalConsentRecords,
                consent: initialConsent,
                subscriptionUpdate: nextSubscriptionUpdate,
              });
              acknowledgmentDeliveryId = await queueRenewalAcknowledgment({
                deps,
                transaction,
                consent,
              });
            }

            // BUG-386: marked whether or not the write was kept. The write
            // guard declines a canceled subscription while the stored row
            // names another that is current and entitled, and its consent
            // records must still start their retention clock.
            if (nextSubscriptionUpdate.status === 'canceled') {
              await markCanceledSubscriptionTerminated(
                deps,
                renewalConsentRecords,
                nextSubscriptionUpdate,
              );
            }

            await stripeEvents.markProcessed(event.eventId);
            return write;
          } catch (error) {
            if (error instanceof StripeWebhookAlreadyProcessed) {
              throw error;
            }
            processingError = error;
            hasProcessingError = true;
            throw error;
          }
        }),
    });
  } catch (transactionError) {
    if (transactionError instanceof StripeWebhookAlreadyProcessed) {
      // Another delivery committed this event first. A completion's sweep
      // runs again, since a failed sweep is what makes Stripe send it again,
      // but only if this environment holds the user's subscription: a
      // missing-user completion is recorded as processed too, and sweeps
      // nothing.
      const sweep =
        event.completedSubscriptionCheckout &&
        (await deps.subscriptionVersions.findObservationVersionByUserId(
          discoveredUserId,
        )) !== null
          ? await attemptStep(() =>
              expireOtherOpenCheckoutSessions(deps, event),
            )
          : STEP_SUCCEEDED;
      // So does the card-only invoice step, for the subscription this event
      // stored, even when the sweep fails again; one the write guard kept
      // out, or a missing user's, asks for nothing. Both are safe to repeat.
      const redeliveredSubscriptionId =
        (await deps.subscriptionVersions.findExternalSubscriptionIdByUserId(
          discoveredUserId,
        )) === subscriptionUpdate.externalSubscriptionId
          ? subscriptionUpdate.externalSubscriptionId
          : null;
      // The delivery that committed can have stopped before its alert, so it
      // is raised again; the alerts' cooldown keeps a repeat quiet.
      if (redeliveredSubscriptionId && event.unusableTrialConsent) {
        await raiseUnusableTrialConsent(deps);
      }
      const invoiceStep = await attemptCardOnlyInvoices(
        deps,
        redeliveredSubscriptionId,
      );
      const failure = deliveryFailure(
        deps,
        event,
        sweep,
        invoiceStep,
        redeliveredSubscriptionId,
      );
      if (failure.failed) throw failure.error;
      return;
    }

    // Not this environment's user, so not its customer either: nothing is
    // swept. The warning follows the acknowledgment: if that write fails,
    // its error is the one thrown and logged (DEBT-458).
    if (isSubscriptionUserMissingError(transactionError)) {
      await persistAcknowledgedOutcome(deps, event, subscriptionUpdate);
      deps.logger.warn(
        {
          reason: 'user_missing',
          eventId: event.eventId,
          eventType: event.type,
          stripeCustomerId: subscriptionUpdate.externalCustomerId,
          userId: transactionError.userId,
        },
        'Acknowledging Stripe subscription webhook for missing local user',
      );
      return;
    }

    throw hasProcessingError ? processingError : transactionError;
  }

  const competitor = kept.overEntitledCompetitor;
  if (competitor) {
    deps.logger.warn(
      {
        eventId: event.eventId,
        userId: competitor.userId,
        stripeCustomerId: competitor.externalCustomerId,
        externalSubscriptionId: competitor.externalSubscriptionId,
        status: competitor.status,
      },
      'Kept the stored subscription over an entitled competing one',
    );
    await deps.operationalAlerts.raise({
      kind: 'stripe_duplicate_subscription',
      count: 1,
    });
  }

  if (kept.hasUnusableTrialConsent) await raiseUnusableTrialConsent(deps);

  // The sweep goes first, so a slow acknowledgment send does not hold the
  // customer's other Sessions open; a failed sweep still lets the
  // acknowledgment go before it fails the delivery.
  const sweep = await attemptStep(() =>
    expireOtherOpenCheckoutSessions(deps, event),
  );
  if (acknowledgmentDeliveryId) {
    await dispatchRenewalAcknowledgment(
      deps,
      event.eventId,
      acknowledgmentDeliveryId,
    );
  }
  // BUG-385: the stored subscription's invoices offer only cards. It runs
  // after the acknowledgment, so a slow Stripe does not hold that, and even
  // when the sweep failed; a failure fails the delivery, as the sweep's does.
  const invoiceStep = await attemptCardOnlyInvoices(
    deps,
    kept.storedSubscriptionId,
  );
  const failure = deliveryFailure(
    deps,
    event,
    sweep,
    invoiceStep,
    kept.storedSubscriptionId,
  );
  if (failure.failed) throw failure.error;
}

type StepOutcome = { failed: false } | { failed: true; error: unknown };

const STEP_SUCCEEDED: StepOutcome = { failed: false };

async function attemptStep(step: () => Promise<void>): Promise<StepOutcome> {
  try {
    await step();
    return STEP_SUCCEEDED;
  } catch (error) {
    return { failed: true, error };
  }
}

function attemptCardOnlyInvoices(
  deps: StripeWebhookDeps,
  externalSubscriptionId: string | null,
): Promise<StepOutcome> {
  if (!externalSubscriptionId) return Promise.resolve(STEP_SUCCEEDED);
  return attemptStep(() =>
    deps.paymentGateway.restrictSubscriptionInvoicesToCards({
      externalSubscriptionId,
    }),
  );
}

// A failed sweep or card-only invoice step fails the delivery, so Stripe
// sends it again. The sweep's failure is the one the caller throws; a step
// error beside it would otherwise be lost, so it is logged.
function deliveryFailure(
  deps: StripeWebhookDeps,
  event: StripeWebhookEvent,
  sweep: StepOutcome,
  invoiceStep: StepOutcome,
  externalSubscriptionId: string | null,
): StepOutcome {
  if (!sweep.failed) return invoiceStep;
  if (invoiceStep.failed) {
    deps.logger.error(
      {
        eventId: event.eventId,
        externalSubscriptionId,
        error: projectSafeErrorDiagnostics(invoiceStep.error),
      },
      "Could not set a stored subscription's invoice payment methods to cards; the delivery fails for the completion sweep",
    );
  }
  return sweep;
}

// BUG-343 option 3: once this environment has stored a completed
// subscription Checkout's subscription, so the customer is its own, end the
// customer's other open subscription Sessions created before the event; any
// of them could otherwise create a second subscription for up to 24 hours. A
// failure fails the delivery after the event is recorded as processed, so
// Stripe sends it again and the already-processed path sweeps again.
async function expireOtherOpenCheckoutSessions(
  deps: StripeWebhookDeps,
  event: StripeWebhookEvent,
): Promise<void> {
  const completion = event.completedSubscriptionCheckout;
  if (!completion) return;
  await deps.paymentGateway.expireOtherOpenCheckoutSessions({
    externalCustomerId: completion.externalCustomerId,
    keepSessionId: completion.sessionId,
    ...(event.occurredAt ? { createdBefore: event.occurredAt } : {}),
  });
}

async function processStripeWebhookWithinSpan(
  deps: StripeWebhookDeps,
  input: StripeWebhookInput,
): Promise<void> {
  let event: StripeWebhookEvent;
  try {
    event = await deps.paymentGateway.processWebhookEvent(
      input.rawBody,
      input.signature,
    );
  } catch (error) {
    if (isMissingStripeSubscriptionUserIdError(error)) {
      deps.logger.warn(
        {
          reason: 'metadata_missing',
          code: error.code,
          fieldErrors: error.fieldErrors,
        },
        'Skipping Stripe subscription webhook with missing metadata.user_id',
      );
      return;
    }

    if (isE2EOwnerMismatchEvent(error)) {
      deps.logger.warn(
        {
          reason: 'e2e_owner_mismatch',
          code: error.code,
          fieldErrors: error.fieldErrors,
        },
        'Skipping Stripe subscription webhook from a different E2E owner',
      );
      return;
    }

    throw error;
  }

  let processingError: unknown;
  let hasProcessingError = false;

  try {
    if (event.trialPaymentMethodSetupCompletion) {
      await processTrialPaymentMethodSetupWebhook(
        deps,
        event,
        event.trialPaymentMethodSetupCompletion,
      );
    } else if (event.trialPaymentMethodSetupExpiration) {
      await processTrialPaymentMethodSetupExpiration(
        deps,
        event,
        event.trialPaymentMethodSetupExpiration,
      );
    } else if (event.subscriptionUpdate) {
      await processSubscriptionWebhook(
        deps,
        input,
        event,
        event.subscriptionUpdate,
      );
    } else {
      await deps.transaction(async ({ stripeEvents }) => {
        const claimed = await stripeEvents.claim(event.eventId, event.type);
        if (!claimed) {
          const snapshot = await stripeEvents.peek(event.eventId);
          if (snapshot && isSuccessfullyProcessed(snapshot)) {
            return;
          }
        }

        const current = await stripeEvents.lock(event.eventId);
        if (isSuccessfullyProcessed(current)) {
          return;
        }

        try {
          await stripeEvents.markProcessed(event.eventId);
        } catch (error) {
          processingError = error;
          hasProcessingError = true;
          throw error;
        }
      });
    }
  } catch (transactionError) {
    const originalError = hasProcessingError
      ? processingError
      : transactionError;
    await persistFailure(deps, event, originalError);
    throw originalError;
  }

  // Best-effort cleanup: prune old stripe events.
  // Idempotency keys and rate limits are pruned in their own hot paths
  // (withIdempotency and DrizzleRateLimiter.limit respectively).
  const cutoff = new Date(
    deps.now().getTime() - PROCESSED_STRIPE_EVENTS_RETENTION_MS,
  );

  try {
    await deps.transaction(async ({ stripeEvents }) => {
      await stripeEvents.pruneProcessedBefore(cutoff, PRUNE_BATCH_LIMIT);
    });
  } catch (error) {
    deps.logger.warn(
      {
        eventId: event.eventId,
        error: projectSafeErrorDiagnostics(error),
      },
      'Stripe event pruning failed',
    );
  }

  try {
    await deps.transaction(async ({ renewalConsentRecords }) => {
      await new PruneRenewalConsentsUseCase(
        renewalConsentRecords,
        deps.now,
      ).execute();
    });
  } catch (error) {
    deps.logger.warn(
      {
        eventId: event.eventId,
        error: projectSafeErrorDiagnostics(error),
      },
      'Renewal consent pruning failed',
    );
  }
}

export async function processStripeWebhook(
  deps: StripeWebhookDeps,
  input: StripeWebhookInput,
): Promise<void> {
  const family = SERVER_SPAN_FAMILIES.stripe.parent;
  return startServerSpan(family, {}, async (span) => {
    try {
      await processStripeWebhookWithinSpan(deps, input);
    } catch (error) {
      if (isApplicationError(error)) {
        span.setAttributes({
          'app.error_code': error.code,
        });
      }
      throw error;
    }
  });
}
