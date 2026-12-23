// db/schema.ts

import { desc, relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { DAY_MS } from '@/src/domain/services/time-constants';
import { AllDifficulties } from '@/src/domain/value-objects/question-difficulty';

// WHY: This file exceeds the 300-line soft guideline intentionally.
// Biome's line limit covers test files only; DEBT-224 keeps 300 lines as the design guideline.
// It is a deep module (Ousterhout) with a single responsibility: define the complete relational schema contract (enums, tables, relations, and inferred types) as one SSOT.
// Splitting would scatter tightly coupled table, relation, and type definitions, making schema changes easier to miss and increasing migration drift risk.
// Reviewed in DEBT-224 audit (2026-02-18).
/**
 * ENUMS
 */
export const questionDifficultyEnum = pgEnum(
  'question_difficulty',
  AllDifficulties,
);

export const questionStatusEnum = pgEnum('question_status', [
  'draft',
  'published',
  'archived',
]);

export const tagKindEnum = pgEnum('tag_kind', [
  'topic', // clinical topic
  'substance', // alcohol/opioids/etc
  'treatment', // meds/psychosocial tx
  'diagnosis', // DSM/ICD category
]);

export const practiceModeEnum = pgEnum('practice_mode', [
  'tutor', // shows explanation immediately after answer
  'exam', // hides correctness/explanation until session ends
]);

export const stripeSubscriptionStatusEnum = pgEnum(
  'stripe_subscription_status',
  [
    'incomplete',
    'incomplete_expired',
    'trialing',
    'active',
    'past_due',
    'canceled',
    'unpaid',
    'paused',
  ],
);

export const trialPaymentMethodSetupOperationStatusEnum = pgEnum(
  'trial_payment_method_setup_operation_status',
  ['pending', 'processing', 'completed', 'terminal', 'expired'],
);

export const renewalConsentKindEnum = pgEnum('renewal_consent_kind', [
  'initial_offer',
  'price_increase',
]);

export const renewalConsentSourceEnum = pgEnum('renewal_consent_source', [
  'stripe_checkout',
  'stripe_setup',
  'application',
]);

export const renewalNoticeKindEnum = pgEnum('renewal_notice_kind', [
  'acknowledgment',
  'annual_reminder',
  'renewal_notice',
  'material_change',
  'fee_change',
  // DEBT-414 F02: a monthly subscriber's yearly reminder.
  'anniversary_reminder',
]);

export const renewalNoticeDeliveryStatusEnum = pgEnum(
  'renewal_notice_delivery_status',
  [
    'queued',
    'processing',
    'delivered',
    'transient_failure',
    'terminal_failure',
    'outcome_unknown',
    // DEBT-414 F07: the provider accepted the message. 'delivered' is kept for
    // delivery evidence; rows before this value existed recorded acceptance.
    'accepted',
  ],
);

export const attemptRetryOriginEnum = pgEnum('attempt_retry_origin', [
  'history',
  'dashboard',
  'bookmarks',
  'session_review',
  'other',
]);

export const questionFeedbackKindEnum = pgEnum('question_feedback_kind', [
  'rating',
  'report',
]);

export const questionFeedbackRatingEnum = pgEnum('question_feedback_rating', [
  'helpful',
  'not_helpful',
]);

export const questionFeedbackCategoryEnum = pgEnum(
  'question_feedback_category',
  [
    'incorrect_answer',
    'ambiguous_wording',
    'typo_formatting',
    'outdated_reference',
    'other',
  ],
);

/**
 * TYPES (shared)
 */
export type QuestionDifficulty =
  (typeof questionDifficultyEnum.enumValues)[number];
export type QuestionStatus = (typeof questionStatusEnum.enumValues)[number];
export type TagKind = (typeof tagKindEnum.enumValues)[number];
export type PracticeMode = (typeof practiceModeEnum.enumValues)[number];
export type StripeSubscriptionStatus =
  (typeof stripeSubscriptionStatusEnum.enumValues)[number];
export type TrialPaymentMethodSetupOperationStatus =
  (typeof trialPaymentMethodSetupOperationStatusEnum.enumValues)[number];
export type RenewalConsentKind =
  (typeof renewalConsentKindEnum.enumValues)[number];
export type RenewalConsentSource =
  (typeof renewalConsentSourceEnum.enumValues)[number];
export type RenewalNoticeKind =
  (typeof renewalNoticeKindEnum.enumValues)[number];
export type RenewalNoticeDeliveryStatus =
  (typeof renewalNoticeDeliveryStatusEnum.enumValues)[number];
export type AttemptRetryOrigin =
  (typeof attemptRetryOriginEnum.enumValues)[number];
export type QuestionFeedbackKind =
  (typeof questionFeedbackKindEnum.enumValues)[number];
export type QuestionFeedbackRating =
  (typeof questionFeedbackRatingEnum.enumValues)[number];
export type QuestionFeedbackCategory =
  (typeof questionFeedbackCategoryEnum.enumValues)[number];

export type PracticeSessionParams = {
  count: number; // number of questions in this session
  tagSlugs: string[]; // filter; empty = no tag filter
  difficulties: QuestionDifficulty[]; // filter; empty = no difficulty filter
  // DEBT-433: this ordered list is coupled to
  // practice_session_question_states.position. Any direct writer or migration
  // that changes one side must update the other in the same transaction;
  // toOrderedDomainQuestionStates fails loud with INTERNAL_ERROR on mismatch.
  questionIds: string[]; // ordered UUID list selected at session start
};

/**
 * TABLES
 */

// users
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clerkUserId: varchar('clerk_user_id', { length: 64 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    clerkUserIdUq: uniqueIndex('users_clerk_user_id_uq').on(t.clerkUserId),
    emailUq: uniqueIndex('users_email_uq').on(t.email),
  }),
);

// stripe_customers
export const stripeCustomers = pgTable(
  'stripe_customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeCustomerId: varchar('stripe_customer_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userIdUq: uniqueIndex('stripe_customers_user_id_uq').on(t.userId),
    stripeCustomerIdUq: uniqueIndex(
      'stripe_customers_stripe_customer_id_uq',
    ).on(t.stripeCustomerId),
  }),
);

// stripe_subscriptions
export const stripeSubscriptions = pgTable(
  'stripe_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeSubscriptionId: varchar('stripe_subscription_id', {
      length: 255,
    }).notNull(),
    status: stripeSubscriptionStatusEnum('status').notNull(),
    priceId: varchar('price_id', { length: 255 }).notNull(),
    currentPeriodEnd: timestamp('current_period_end', {
      withTimezone: true,
    }).notNull(),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    // DEBT-414 F02: Stripe's start_date and billing_cycle_anchor. Nullable
    // until every row has been rewritten by the new code (expand step).
    startedAt: timestamp('started_at', { withTimezone: true }),
    billingCycleAnchor: timestamp('billing_cycle_anchor', {
      withTimezone: true,
    }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userIdUq: uniqueIndex('stripe_subscriptions_user_id_uq').on(t.userId),
    stripeSubscriptionIdUq: uniqueIndex(
      'stripe_subscriptions_stripe_subscription_id_uq',
    ).on(t.stripeSubscriptionId),
    userStatusIdx: index('stripe_subscriptions_user_status_idx').on(
      t.userId,
      t.status,
    ),
  }),
);

// trial_payment_method_setup_operations
export const trialPaymentMethodSetupOperations = pgTable(
  'trial_payment_method_setup_operations',
  {
    sessionId: varchar('session_id', { length: 255 }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeCustomerId: varchar('stripe_customer_id', {
      length: 255,
    }).notNull(),
    stripeSubscriptionId: varchar('stripe_subscription_id', {
      length: 255,
    }).notNull(),
    plan: varchar('plan', { length: 16 }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    frequency: varchar('frequency', { length: 16 }).notNull(),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }).notNull(),
    disclosureSnapshot: text('disclosure_snapshot').notNull(),
    disclosureVersion: varchar('disclosure_version', {
      length: 64,
    }).notNull(),
    termsVersion: varchar('terms_version', { length: 64 }).notNull(),
    termsHash: varchar('terms_hash', { length: 128 }).notNull(),
    cancellationMethod: text('cancellation_method').notNull(),
    status: trialPaymentMethodSetupOperationStatusEnum('status')
      .notNull()
      .default('pending'),
    claimId: varchar('claim_id', { length: 255 }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    stripePaymentMethodId: varchar('stripe_payment_method_id', {
      length: 255,
    }),
    paymentMethodAttachedAt: timestamp('payment_method_attached_at', {
      withTimezone: true,
    }),
    subscriptionDefaultSetAt: timestamp('subscription_default_set_at', {
      withTimezone: true,
    }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    terminalAt: timestamp('terminal_at', { withTimezone: true }),
    terminalReason: varchar('terminal_reason', { length: 64 }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userIdIdx: index('trial_payment_method_setup_operations_user_id_idx').on(
      t.userId,
    ),
    statusClaimedAtIdx: index(
      'trial_payment_method_setup_operations_status_claimed_at_idx',
    ).on(t.status, t.claimedAt),
    statusExpiredAtIdx: index(
      'trial_payment_method_setup_operations_status_expired_at_idx',
    ).on(t.status, t.expiredAt),
  }),
);

export const RENEWAL_CONSENT_CHECKOUT_SESSION_UQ =
  'renewal_consent_records_checkout_session_uq';
export const RENEWAL_CONSENT_SETUP_SESSION_UQ =
  'renewal_consent_records_setup_session_uq';

export const renewalConsentRecords = pgTable(
  'renewal_consent_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    consumerReference: varchar('consumer_reference', { length: 64 }).notNull(),
    stripeCustomerId: varchar('stripe_customer_id', { length: 255 }).notNull(),
    stripeSubscriptionId: varchar('stripe_subscription_id', {
      length: 255,
    }).notNull(),
    checkoutSessionId: varchar('checkout_session_id', { length: 255 }),
    setupSessionId: varchar('setup_session_id', { length: 255 }),
    applicationSourceId: varchar('application_source_id', { length: 255 }),
    plan: varchar('plan', { length: 16 }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    frequency: varchar('frequency', { length: 16 }).notNull(),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    cancellationDeadline: timestamp('cancellation_deadline', {
      withTimezone: true,
    }).notNull(),
    cancellationMethod: text('cancellation_method').notNull(),
    disclosureSnapshot: text('disclosure_snapshot').notNull(),
    disclosureVersion: varchar('disclosure_version', {
      length: 64,
    }).notNull(),
    termsVersion: varchar('terms_version', { length: 64 }).notNull(),
    termsHash: varchar('terms_hash', { length: 128 }).notNull(),
    consentSource: renewalConsentSourceEnum('consent_source').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull(),
    consentKind: renewalConsentKindEnum('consent_kind').notNull(),
    priorAmountCents: integer('prior_amount_cents'),
    proposedAmountCents: integer('proposed_amount_cents'),
    effectiveRenewalAt: timestamp('effective_renewal_at', {
      withTimezone: true,
    }),
    subscriptionTerminatedAt: timestamp('subscription_terminated_at', {
      withTimezone: true,
    }),
    retainUntil: timestamp('retain_until', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    checkoutSessionUq: uniqueIndex(RENEWAL_CONSENT_CHECKOUT_SESSION_UQ)
      .on(t.checkoutSessionId)
      .where(sql`${t.checkoutSessionId} IS NOT NULL`),
    setupSessionUq: uniqueIndex(RENEWAL_CONSENT_SETUP_SESSION_UQ)
      .on(t.setupSessionId)
      .where(sql`${t.setupSessionId} IS NOT NULL`),
    applicationSourceUq: uniqueIndex(
      'renewal_consent_records_application_source_uq',
    )
      .on(t.applicationSourceId)
      .where(sql`${t.applicationSourceId} IS NOT NULL`),
    consumerReferenceIdx: index(
      'renewal_consent_records_consumer_reference_idx',
    ).on(t.consumerReference),
    subscriptionAcceptedAtIdx: index(
      'renewal_consent_records_subscription_accepted_at_idx',
    ).on(t.stripeSubscriptionId, t.acceptedAt),
    retentionIdx: index('renewal_consent_records_retention_idx').on(
      t.subscriptionTerminatedAt,
      t.retainUntil,
    ),
    sourceSessionChk: check(
      'renewal_consent_records_source_session_chk',
      sql`(${t.consentSource} = 'stripe_checkout' AND ${t.checkoutSessionId} IS NOT NULL AND ${t.setupSessionId} IS NULL AND ${t.applicationSourceId} IS NULL)
          OR (${t.consentSource} = 'stripe_setup' AND ${t.setupSessionId} IS NOT NULL AND ${t.checkoutSessionId} IS NULL AND ${t.applicationSourceId} IS NULL)
          OR (${t.consentSource} = 'application' AND ${t.checkoutSessionId} IS NULL AND ${t.setupSessionId} IS NULL AND ${t.applicationSourceId} IS NOT NULL)`,
    ),
    amountChk: check(
      'renewal_consent_records_amount_chk',
      sql`${t.amountCents} > 0
          AND (${t.priorAmountCents} IS NULL OR ${t.priorAmountCents} > 0)
          AND (${t.proposedAmountCents} IS NULL OR ${t.proposedAmountCents} > 0)`,
    ),
    kindTermsChk: check(
      'renewal_consent_records_kind_terms_chk',
      sql`(${t.consentKind} = 'initial_offer' AND ${t.priorAmountCents} IS NULL AND ${t.proposedAmountCents} IS NULL AND ${t.effectiveRenewalAt} IS NULL)
          OR (${t.consentKind} = 'price_increase' AND ${t.priorAmountCents} IS NOT NULL AND ${t.proposedAmountCents} IS NOT NULL AND ${t.effectiveRenewalAt} IS NOT NULL)`,
    ),
  }),
);

export const RENEWAL_NOTICE_ACKNOWLEDGMENT_UQ =
  'renewal_notice_deliveries_acknowledgment_uq';
export const RENEWAL_NOTICE_SCHEDULED_UQ =
  'renewal_notice_deliveries_scheduled_uq';

export const renewalNoticeDeliveries = pgTable(
  'renewal_notice_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    noticeKind: renewalNoticeKindEnum('notice_kind').notNull(),
    consentRecordId: uuid('consent_record_id').references(
      () => renewalConsentRecords.id,
      { onDelete: 'cascade' },
    ),
    stripeSubscriptionId: varchar('stripe_subscription_id', { length: 255 }),
    applicableAt: timestamp('applicable_at', { withTimezone: true }),
    disclosureVersion: varchar('disclosure_version', {
      length: 64,
    }).notNull(),
    destination: varchar('destination', { length: 320 }).notNull(),
    providerIdempotencyKey: varchar('provider_idempotency_key', {
      length: 255,
    }).notNull(),
    payloadSnapshot: text('payload_snapshot').notNull(),
    payloadHash: varchar('payload_hash', { length: 64 }).notNull(),
    status: renewalNoticeDeliveryStatusEnum('status')
      .notNull()
      .default('queued'),
    providerEventId: varchar('provider_event_id', { length: 255 }),
    attemptCount: integer('attempt_count').notNull().default(0),
    attemptId: varchar('attempt_id', { length: 255 }),
    attemptStartedAt: timestamp('attempt_started_at', { withTimezone: true }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    failureClass: varchar('failure_class', { length: 64 }),
    failureCode: varchar('failure_code', { length: 128 }),
    requeueReason: text('requeue_reason'),
    requeuedAt: timestamp('requeued_at', { withTimezone: true }),
    requeuedBy: varchar('requeued_by', { length: 255 }),
    requeueAudit: jsonb('requeue_audit')
      .$type<
        Array<{
          reason: string;
          requeuedAt: string;
          requeuedBy: string;
          confirmedNoSend: boolean;
          priorStatus: 'terminal_failure' | 'outcome_unknown';
          priorAttemptCount?: number;
          priorProviderEventId?: string | null;
          otherFailedProviderEventIds?: string[];
        }>
      >()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    providerIdempotencyKeyUq: uniqueIndex(
      'renewal_notice_deliveries_provider_idempotency_key_uq',
    ).on(t.providerIdempotencyKey),
    acknowledgmentUq: uniqueIndex(RENEWAL_NOTICE_ACKNOWLEDGMENT_UQ)
      .on(t.noticeKind, t.consentRecordId, t.destination)
      .where(sql`${t.noticeKind} = 'acknowledgment'`),
    scheduledUq: uniqueIndex(RENEWAL_NOTICE_SCHEDULED_UQ)
      .on(
        t.noticeKind,
        t.stripeSubscriptionId,
        t.applicableAt,
        t.disclosureVersion,
        t.destination,
      )
      .where(
        // Every kind but the acknowledgment is scheduled. Naming only
        // 'acknowledgment' keeps this valid in the transaction that adds a
        // kind: Postgres rejects a new enum value used before it commits.
        sql`${t.noticeKind} <> 'acknowledgment'`,
      ),
    statusNextAttemptIdx: index(
      'renewal_notice_deliveries_status_next_attempt_idx',
    ).on(t.status, t.nextAttemptAt),
    keyShapeChk: check(
      'renewal_notice_deliveries_key_shape_chk',
      sql`(${t.noticeKind} = 'acknowledgment' AND ${t.consentRecordId} IS NOT NULL AND ${t.stripeSubscriptionId} IS NULL AND ${t.applicableAt} IS NULL)
          OR (${t.noticeKind} <> 'acknowledgment' AND ${t.consentRecordId} IS NULL AND ${t.stripeSubscriptionId} IS NOT NULL AND ${t.applicableAt} IS NOT NULL)`,
    ),
    attemptCountChk: check(
      'renewal_notice_deliveries_attempt_count_chk',
      sql`${t.attemptCount} >= 0`,
    ),
  }),
);

// stripe_events (id = Stripe event id)
export const stripeEvents = pgTable(
  'stripe_events',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    type: varchar('type', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => ({
    typeIdx: index('stripe_events_type_idx').on(t.type),
    processedAtIdx: index('stripe_events_processed_at_idx').on(t.processedAt),
  }),
);

// clerk_events (id = Svix delivery id)
export const clerkEvents = pgTable(
  'clerk_events',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    type: varchar('type', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => ({
    typeIdx: index('clerk_events_type_idx').on(t.type),
    processedAtIdx: index('clerk_events_processed_at_idx').on(t.processedAt),
  }),
);

// deleted_clerk_users
export const deletedClerkUsers = pgTable(
  'deleted_clerk_users',
  {
    clerkUserId: varchar('clerk_user_id', { length: 64 }).primaryKey(),
    deletedAt: timestamp('deleted_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    deletedAtIdx: index('deleted_clerk_users_deleted_at_idx').on(t.deletedAt),
  }),
);

// operational_alert_drills (DEBT-505): one row per fixed 30-day drill cycle,
// claimed by the renewal job's first run in that cycle. Rows are never pruned:
// the rate limiter keeps its counters for a day only.
export const operationalAlertDrills = pgTable('operational_alert_drills', {
  cycle: integer('cycle').primaryKey(),
  claimedAt: timestamp('claimed_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// pending_stripe_cancellations (legacy physical name for customer-cleanup obligations)
// Each row is a deleted account's outstanding Stripe Customer deletion. It
// keeps stripe_customer_id because the user, stripe_customers and
// stripe_subscriptions rows are already gone: the scheduled drain works from
// this row alone, and reconcile can never see the orphan. event_id cascades
// from clerk_events, so a future clerk_events prune must skip events that
// still own a row here, or it silently erases the obligation (BUG-246).
export const pendingStripeCancellations = pgTable(
  'pending_stripe_cancellations',
  {
    eventId: varchar('event_id', { length: 255 })
      .primaryKey()
      .references(() => clerkEvents.id, { onDelete: 'cascade' }),
    stripeCustomerId: varchar('stripe_customer_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    createdAtIdx: index('pending_stripe_cancellations_created_at_idx').on(
      t.createdAt,
    ),
  }),
);

// stripe_reconcile_runs
// DEBT-501 item 9: one row per scheduled full reconcile run. The route records
// its start once CRON_SECRET passes, and its finish, with the failed rows'
// subscription IDs, when the reconciliation returns with a row that did not
// fail. The renewal job reads them to report a run that never started or
// never finished, marking it reported once its alert is sent. The timestamps
// come from the application's clock, so no CHECK orders them.
export const stripeReconcileRuns = pgTable(
  'stripe_reconcile_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    failedSubscriptionIds: text('failed_subscription_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    reportedAt: timestamp('reported_at', { withTimezone: true }),
  },
  (t) => ({
    startedAtIdx: index('stripe_reconcile_runs_started_at_idx').on(t.startedAt),
  }),
);

// clerk_backend_call_usage (composite PK: bucket + period_start)
// DEBT-503 item 4, step 1: the renewal and reconcile jobs' roll-up of the
// Clerk limiter's per-minute counters in rate_limits, one row per bucket, with
// no address or session in it. Each bucket's period starts where its previous
// row ended, at most a day back, since rate_limits keeps counters for a day
// only; runs hold an advisory lock, so a bucket's rows never overlap.
// counted_over_limit is how far past per_minute_limit the counts went: the
// requests refused for the request buckets while that limit applied, and the
// failures past the alert threshold for call-failed and token-rejected.
export const clerkBackendCallUsage = pgTable(
  'clerk_backend_call_usage',
  {
    bucket: varchar('bucket', { length: 128 }).notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    perMinuteLimit: integer('per_minute_limit').notNull(),
    counted: bigint('counted', { mode: 'number' }).notNull(),
    busiestMinute: integer('busiest_minute').notNull(),
    windowsOverLimit: bigint('windows_over_limit', {
      mode: 'number',
    }).notNull(),
    countedOverLimit: bigint('counted_over_limit', {
      mode: 'number',
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.bucket, t.periodStart] }),
    periodChk: check(
      'clerk_backend_call_usage_period_chk',
      sql`${t.periodStart} < ${t.periodEnd}`,
    ),
  }),
);

// rate_limits (composite PK: key + window_start)
// A key's longest length; the limiter stores a longer one by its digest.
export const RATE_LIMIT_KEY_MAX_LENGTH = 255;
export const rateLimits = pgTable(
  'rate_limits',
  {
    key: varchar('key', { length: RATE_LIMIT_KEY_MAX_LENGTH }).notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    count: integer('count').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.key, t.windowStart] }),
    windowStartIdx: index('rate_limits_window_start_idx').on(t.windowStart),
  }),
);

// idempotency_keys (composite PK: user_id + action + key)
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 255 }).notNull(),
    key: varchar('key', { length: 255 }).notNull(),
    resultJson: jsonb('result_json').$type<unknown>(),
    errorCode: varchar('error_code', { length: 255 }),
    errorMessage: text('error_message'),
    errorFieldErrors: jsonb('error_field_errors').$type<unknown>(),
    errorDetails: jsonb('error_details').$type<unknown>(),
    claimedAt: timestamp('claimed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.action, t.key] }),
    expiresAtIdx: index('idempotency_keys_expires_at_idx').on(t.expiresAt),
  }),
);

// questions
export const QUESTIONS_CURRENT_REVISION_FK = 'questions_current_revision_fk';

export const questions = pgTable(
  'questions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: varchar('slug', { length: 255 }).notNull(),
    // ADR-021 phase 3: content lives only in revisions. Migration 0043
    // stopped writing the legacy text columns and 0044 dropped them.
    status: questionStatusEnum('status').notNull(),
    // ADR-021: the revision new selections use. Its foreign key is
    // DEFERRABLE INITIALLY DEFERRED (migration 0043), so a new question and
    // its first revision can each point at the other in one transaction.
    currentRevisionId: uuid('current_revision_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    slugUq: uniqueIndex('questions_slug_uq').on(t.slug),
    // The current revision must be one of this question's revisions.
    currentRevisionFk: foreignKey({
      name: QUESTIONS_CURRENT_REVISION_FK,
      columns: [t.currentRevisionId, t.id],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }),
    statusCreatedAtIdx: index('questions_status_created_at_idx').on(
      t.status,
      desc(t.createdAt),
    ),
  }),
);

// question_revisions (ADR-021): learner-visible content by revision. Phase 1
// is the expand step of a parallel change: revision 1 mirrors each question's
// legacy row, kept in sync by sync_question_revision_v1 (migration 0039).
// Phase 2b (migration 0042) retired that function and made revisions and
// their choices append-only: a trigger rejects every update to either.
export const QUESTION_REVISIONS_ID_QUESTION_ID_UQ =
  'question_revisions_id_question_id_uq';
export const QUESTION_REVISION_CANONICALIZATION_VERSIONS = [
  'stored-fields-json-v1',
] as const;

export const questionRevisions = pgTable(
  'question_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionId: uuid('question_id')
      .notNull()
      .references((): AnyPgColumn => questions.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull(),
    stemMd: text('stem_md').notNull(),
    explanationMd: text('explanation_md').notNull(),
    referenceMd: text('reference_md'),
    difficulty: questionDifficultyEnum('difficulty').notNull(),
    canonicalizationVersion: text('canonicalization_version').notNull(),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    idQuestionIdUq: uniqueIndex(QUESTION_REVISIONS_ID_QUESTION_ID_UQ).on(
      t.id,
      t.questionId,
    ),
    questionRevisionNumberUq: uniqueIndex(
      'question_revisions_question_id_revision_number_uq',
    ).on(t.questionId, t.revisionNumber),
    revisionNumberChk: check(
      'question_revisions_revision_number_chk',
      sql`${t.revisionNumber} >= 1`,
    ),
    canonicalizationVersionChk: check(
      'question_revisions_canonicalization_version_chk',
      sql`${t.canonicalizationVersion} = 'stored-fields-json-v1'`,
    ),
    contentHashChk: check(
      'question_revisions_content_hash_chk',
      sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`,
    ),
  }),
);

// choices
export const CHOICES_ID_QUESTION_ID_UQ = 'choices_id_question_id_uq';
// ADR-021 phase 2a: the target of the (selected choice, revision) keys, so a
// history row can only select a choice of the revision it is bound to.
export const CHOICES_ID_QUESTION_REVISION_ID_UQ =
  'choices_id_question_revision_id_uq';
export const CHOICES_QUESTION_REVISION_FK = 'choices_question_revision_fk';
// ADR-021 phase 2b: a choice's label and sort order are unique within its
// revision, so a newer revision may reuse its question's labels.
export const CHOICES_QUESTION_REVISION_ID_LABEL_UQ =
  'choices_question_revision_id_label_uq';
export const CHOICES_QUESTION_REVISION_ID_SORT_ORDER_UQ =
  'choices_question_revision_id_sort_order_uq';

export const choices = pgTable(
  'choices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    label: varchar('label', { length: 4 }).notNull(), // A, B, C, D, E
    textMd: text('text_md').notNull(),
    isCorrect: boolean('is_correct').notNull(),
    explanationMd: text('explanation_md'),
    sortOrder: integer('sort_order').notNull(), // 1..N
    // ADR-021: the revision this choice belongs to (NOT NULL since 0043).
    questionRevisionId: uuid('question_revision_id').notNull(),
  },
  (t) => ({
    idQuestionIdUq: uniqueIndex(CHOICES_ID_QUESTION_ID_UQ).on(
      t.id,
      t.questionId,
    ),
    idQuestionRevisionIdUq: uniqueIndex(CHOICES_ID_QUESTION_REVISION_ID_UQ).on(
      t.id,
      t.questionRevisionId,
    ),
    questionRevisionFk: foreignKey({
      name: CHOICES_QUESTION_REVISION_FK,
      columns: [t.questionRevisionId, t.questionId],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }).onDelete('cascade'),
    questionRevisionIdx: index('choices_question_revision_id_idx').on(
      t.questionRevisionId,
    ),
    questionIdIdx: index('choices_question_id_idx').on(t.questionId),
    revisionLabelUq: uniqueIndex(CHOICES_QUESTION_REVISION_ID_LABEL_UQ).on(
      t.questionRevisionId,
      t.label,
    ),
    revisionSortOrderUq: uniqueIndex(
      CHOICES_QUESTION_REVISION_ID_SORT_ORDER_UQ,
    ).on(t.questionRevisionId, t.sortOrder),
  }),
);

// question_withdrawals (ADR-021 decision 5): the permanent half of the
// revocation overlay, so no release, older or newer, can make a withdrawn
// revision selectable again. Withdrawal is per question (#953): every
// revision of a withdrawn question has a row. Migration 0045 recorded one for
// every revision of each question archived before it.
export const QUESTION_WITHDRAWALS_QUESTION_REVISION_FK =
  'question_withdrawals_question_revision_fk';
export const questionWithdrawals = pgTable(
  'question_withdrawals',
  {
    questionId: uuid('question_id').notNull(),
    questionRevisionId: uuid('question_revision_id').notNull(),
    reason: text('reason').notNull(),
    authority: text('authority').notNull(),
    effectiveAt: timestamp('effective_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.questionId, t.questionRevisionId] }),
    questionRevisionFk: foreignKey({
      name: QUESTION_WITHDRAWALS_QUESTION_REVISION_FK,
      columns: [t.questionRevisionId, t.questionId],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }).onDelete('cascade'),
    reasonChk: check(
      'question_withdrawals_reason_chk',
      sql`${t.reason} ~ '[^[:space:]]'`,
    ),
    authorityChk: check(
      'question_withdrawals_authority_chk',
      sql`${t.authority} ~ '[^[:space:]]'`,
    ),
  }),
);

// question_holds (ADR-021 decision 5): the temporary half of the overlay. An
// unlifted hold keeps its revision out of every activation until it is lifted.
// A revision has at most one unlifted hold. Lifting is a decision too, so it
// records its own reason and authority (migration 0048).
export const QUESTION_HOLDS_QUESTION_REVISION_FK =
  'question_holds_question_revision_fk';
export const QUESTION_HOLDS_UNLIFTED_UQ = 'question_holds_unlifted_uq';
export const questionHolds = pgTable(
  'question_holds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionId: uuid('question_id').notNull(),
    questionRevisionId: uuid('question_revision_id').notNull(),
    reason: text('reason').notNull(),
    authority: text('authority').notNull(),
    placedAt: timestamp('placed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
    liftReason: text('lift_reason'),
    liftAuthority: text('lift_authority'),
  },
  (t) => ({
    questionRevisionFk: foreignKey({
      name: QUESTION_HOLDS_QUESTION_REVISION_FK,
      columns: [t.questionRevisionId, t.questionId],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }).onDelete('cascade'),
    unliftedUq: uniqueIndex(QUESTION_HOLDS_UNLIFTED_UQ)
      .on(t.questionRevisionId)
      .where(sql`lifted_at IS NULL`),
    reasonChk: check(
      'question_holds_reason_chk',
      sql`${t.reason} ~ '[^[:space:]]'`,
    ),
    authorityChk: check(
      'question_holds_authority_chk',
      sql`${t.authority} ~ '[^[:space:]]'`,
    ),
    liftedAfterPlacedChk: check(
      'question_holds_lifted_after_placed_chk',
      sql`${t.liftedAt} IS NULL OR ${t.liftedAt} >= ${t.placedAt}`,
    ),
    liftRecordChk: check(
      'question_holds_lift_record_chk',
      // IS NOT NULL is explicit: a CHECK passes when its expression is NULL,
      // and NULL ~ '...' is NULL.
      sql`(${t.liftedAt} IS NULL AND ${t.liftReason} IS NULL AND ${t.liftAuthority} IS NULL)
        OR (${t.liftedAt} IS NOT NULL
          AND ${t.liftReason} IS NOT NULL AND ${t.liftReason} ~ '[^[:space:]]'
          AND ${t.liftAuthority} IS NOT NULL AND ${t.liftAuthority} ~ '[^[:space:]]')`,
    ),
  }),
);

export const CONTENT_RELEASES_MANIFEST_PARENT_UQ =
  'content_releases_manifest_hash_parent_uq';
export const CONTENT_RELEASES_MANIFEST_ROOT_UQ =
  'content_releases_manifest_hash_root_uq';
// content_releases (ADR-021 decision 4): an immutable, hash-addressed
// manifest and the selectable set it names. A trigger rejects every update to
// a release or its items (migration 0047).
export const contentReleases = pgTable(
  'content_releases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    manifest: jsonb('manifest').notNull(),
    manifestHash: varchar('manifest_hash', { length: 64 }).notNull(),
    parentReleaseId: uuid('parent_release_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    parentReleaseFk: foreignKey({
      columns: [t.parentReleaseId],
      foreignColumns: [t.id],
    }),
    // A release is its manifest on its base (migration 0048): the same
    // content on another parent is another release.
    manifestHashParentUq: uniqueIndex(CONTENT_RELEASES_MANIFEST_PARENT_UQ)
      .on(t.manifestHash, t.parentReleaseId)
      .where(sql`parent_release_id IS NOT NULL`),
    manifestHashRootUq: uniqueIndex(CONTENT_RELEASES_MANIFEST_ROOT_UQ)
      .on(t.manifestHash)
      .where(sql`parent_release_id IS NULL`),
    manifestHashChk: check(
      'content_releases_manifest_hash_chk',
      sql`${t.manifestHash} ~ '^[0-9a-f]{64}$'`,
    ),
  }),
);

export const CONTENT_RELEASE_ITEMS_QUESTION_REVISION_FK =
  'content_release_items_question_revision_fk';
export const contentReleaseItems = pgTable(
  'content_release_items',
  {
    releaseId: uuid('release_id').notNull(),
    questionId: uuid('question_id').notNull(),
    questionRevisionId: uuid('question_revision_id').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.releaseId, t.questionId] }),
    releaseFk: foreignKey({
      columns: [t.releaseId],
      foreignColumns: [contentReleases.id],
    }).onDelete('cascade'),
    questionRevisionFk: foreignKey({
      name: CONTENT_RELEASE_ITEMS_QUESTION_REVISION_FK,
      columns: [t.questionRevisionId, t.questionId],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }),
  }),
);

// The single active-release pointer. Migration 0047 creates its one row with
// no active release, so the seed and activation can lock it before any
// release exists.
export const contentReleasePointer = pgTable(
  'content_release_pointer',
  {
    id: boolean('id').primaryKey().default(true),
    activeReleaseId: uuid('active_release_id'),
    // Highest source commit admitted by staging or first activation; rollback never lowers it.
    sourceCommit: text('source_commit'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
  },
  (t) => ({
    activeReleaseFk: foreignKey({
      columns: [t.activeReleaseId],
      foreignColumns: [contentReleases.id],
    }),
    singleRowChk: check('content_release_pointer_single_row_chk', sql`${t.id}`),
    sourceCommitChk: check(
      'content_release_pointer_source_commit_chk',
      sql`${t.sourceCommit} IS NULL OR ${t.sourceCommit} ~ '^[0-9a-f]{40}$'`,
    ),
  }),
);

// One row per activation, the release's verification and activation receipt:
// verification and activation commit together.
export const contentReleaseActivations = pgTable(
  'content_release_activations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    releaseId: uuid('release_id').notNull(),
    previousReleaseId: uuid('previous_release_id'),
    activatedAt: timestamp('activated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // DEBT-490: why the activation was made, and on whose authority, as a
    // withdrawal or a hold records (migration 0049).
    reason: text('reason').notNull(),
    authority: text('authority').notNull(),
  },
  (t) => ({
    reasonChk: check(
      'content_release_activations_reason_chk',
      sql`${t.reason} ~ '[^[:space:]]'`,
    ),
    authorityChk: check(
      'content_release_activations_authority_chk',
      sql`${t.authority} ~ '[^[:space:]]'`,
    ),
    releaseFk: foreignKey({
      columns: [t.releaseId],
      foreignColumns: [contentReleases.id],
    }),
    previousReleaseFk: foreignKey({
      columns: [t.previousReleaseId],
      foreignColumns: [contentReleases.id],
    }),
    releaseIdIdx: index('content_release_activations_release_id_idx').on(
      t.releaseId,
    ),
  }),
);

// tags
export const tags = pgTable(
  'tags',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: varchar('slug', { length: 255 }).notNull(),
    name: varchar('name', { length: 255 }).notNull(),
    kind: tagKindEnum('kind').notNull(),
  },
  (t) => ({
    slugUq: uniqueIndex('tags_slug_uq').on(t.slug),
    kindSlugIdx: index('tags_kind_slug_idx').on(t.kind, t.slug),
  }),
);

// question_tags (composite PK)
export const questionTags = pgTable(
  'question_tags',
  {
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.questionId, t.tagId] }),
    tagIdIdx: index('question_tags_tag_id_idx').on(t.tagId),
    questionIdIdx: index('question_tags_question_id_idx').on(t.questionId),
  }),
);

// practice_sessions
export const PRACTICE_SESSIONS_USER_INCOMPLETE_UQ =
  'practice_sessions_user_incomplete_uq';
export const PRACTICE_SESSIONS_PARAMS_JSON_OBJECT_CHK =
  'practice_sessions_params_json_object_chk';

export const practiceSessions = pgTable(
  'practice_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mode: practiceModeEnum('mode').notNull(),
    paramsJson: jsonb('params_json').$type<PracticeSessionParams>().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    userStartedAtIdx: index('practice_sessions_user_started_at_idx').on(
      t.userId,
      desc(t.startedAt),
    ),
    userEndedAtIdx: index('practice_sessions_user_ended_at_idx').on(
      t.userId,
      desc(t.endedAt),
    ),
    userIncompleteUq: uniqueIndex(PRACTICE_SESSIONS_USER_INCOMPLETE_UQ)
      .on(t.userId)
      .where(sql`ended_at IS NULL`),
    paramsJsonObjectChk: check(
      PRACTICE_SESSIONS_PARAMS_JSON_OBJECT_CHK,
      sql`jsonb_typeof(${t.paramsJson}) = 'object'`,
    ),
  }),
);

// practice_session_question_states
export const PRACTICE_SESSION_QUESTION_STATES_SESSION_QUESTION_UQ =
  'practice_session_question_states_session_question_uq';
export const PRACTICE_SESSION_QUESTION_STATES_SESSION_POSITION_UQ =
  'practice_session_question_states_session_position_uq';
export const PRACTICE_SESSION_QUESTION_STATES_QUESTION_ID_IDX =
  'practice_session_question_states_question_id_idx';
export const PRACTICE_SESSION_QUESTION_STATES_LATEST_CHOICE_QUESTION_IDX =
  'practice_session_question_states_latest_choice_question_idx';
export const PRACTICE_SESSION_QUESTION_STATES_DRAFT_CHOICE_QUESTION_IDX =
  'practice_session_question_states_draft_choice_question_idx';
export const PRACTICE_SESSION_QUESTION_STATES_LATEST_CHOICE_QUESTION_FK =
  'practice_session_question_states_latest_choice_question_fk';
export const PRACTICE_SESSION_QUESTION_STATES_DRAFT_CHOICE_QUESTION_FK =
  'practice_session_question_states_draft_choice_question_fk';
export const PRACTICE_SESSION_QUESTION_STATES_QUESTION_REVISION_FK =
  'practice_session_question_states_question_revision_fk';
export const PRACTICE_SESSION_QUESTION_STATES_LATEST_CHOICE_REVISION_FK =
  'practice_session_question_states_latest_choice_revision_fk';
export const PRACTICE_SESSION_QUESTION_STATES_DRAFT_CHOICE_REVISION_FK =
  'practice_session_question_states_draft_choice_revision_fk';
export const PRACTICE_SESSION_QUESTION_STATES_LATEST_ANSWER_CHK =
  'practice_session_question_states_latest_answer_chk';
export const PRACTICE_SESSION_QUESTION_STATES_DRAFT_SAVED_CHK =
  'practice_session_question_states_draft_saved_chk';

export const practiceSessionQuestionStates = pgTable(
  'practice_session_question_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    practiceSessionId: uuid('practice_session_id')
      .notNull()
      .references(() => practiceSessions.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      // Intentionally no cascade: hard-deleting referenced questions should fail
      // so practice-session history cannot silently lose its question anchor.
      // This intentionally differs from attempts.questionId because attempts
      // are derived answer events, while session state anchors session history.
      .references(() => questions.id),
    // DEBT-433: ordinal mirror of practice_sessions.params_json.questionIds.
    // Any direct writer/migration touching either side must update both in one
    // transaction; toOrderedDomainQuestionStates fails loud on drift.
    position: integer('position').notNull(),
    markedForReview: boolean('marked_for_review').notNull().default(false),
    latestSelectedChoiceId: uuid('latest_selected_choice_id'),
    latestIsCorrect: boolean('latest_is_correct'),
    latestAnsweredAt: timestamp('latest_answered_at', { withTimezone: true }),
    draftSelectedChoiceId: uuid('draft_selected_choice_id'),
    draftSavedAt: timestamp('draft_saved_at', { withTimezone: true }),
    draftCumulativeMs: integer('draft_cumulative_ms').notNull().default(0),
    // ADR-021: the revision this session item shows, bound at session
    // creation (NOT NULL since 0043).
    questionRevisionId: uuid('question_revision_id').notNull(),
    // ADR-022 Amendment (DEBT-494): whether the learner had a fair chance at
    // the item, written by the statement that ends the session; 0050 recorded
    // the sessions already ended. Null while the session is active, and for
    // one ended in the build window before the writer served.
    fairChanceAtEnd: boolean('fair_chance_at_end'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    sessionQuestionUq: uniqueIndex(
      PRACTICE_SESSION_QUESTION_STATES_SESSION_QUESTION_UQ,
    ).on(t.practiceSessionId, t.questionId),
    // DEBT-433: position is the relational mirror of
    // practice_sessions.params_json.questionIds order. Keep direct writes to
    // both sides transactionally coupled; toOrderedDomainQuestionStates rejects
    // count/order drift with INTERNAL_ERROR at read time.
    sessionPositionUq: uniqueIndex(
      PRACTICE_SESSION_QUESTION_STATES_SESSION_POSITION_UQ,
    ).on(t.practiceSessionId, t.position),
    questionIdIdx: index(PRACTICE_SESSION_QUESTION_STATES_QUESTION_ID_IDX).on(
      t.questionId,
    ),
    latestChoiceQuestionIdx: index(
      PRACTICE_SESSION_QUESTION_STATES_LATEST_CHOICE_QUESTION_IDX,
    ).on(t.latestSelectedChoiceId, t.questionId),
    draftChoiceQuestionIdx: index(
      PRACTICE_SESSION_QUESTION_STATES_DRAFT_CHOICE_QUESTION_IDX,
    ).on(t.draftSelectedChoiceId, t.questionId),
    latestChoiceQuestionFk: foreignKey({
      name: PRACTICE_SESSION_QUESTION_STATES_LATEST_CHOICE_QUESTION_FK,
      columns: [t.latestSelectedChoiceId, t.questionId],
      foreignColumns: [choices.id, choices.questionId],
    }).onDelete('restrict'),
    draftChoiceQuestionFk: foreignKey({
      name: PRACTICE_SESSION_QUESTION_STATES_DRAFT_CHOICE_QUESTION_FK,
      columns: [t.draftSelectedChoiceId, t.questionId],
      foreignColumns: [choices.id, choices.questionId],
    }).onDelete('restrict'),
    questionRevisionFk: foreignKey({
      name: PRACTICE_SESSION_QUESTION_STATES_QUESTION_REVISION_FK,
      columns: [t.questionRevisionId, t.questionId],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }).onDelete('restrict'),
    // ADR-021 phase 2a: a selection must belong to the bound revision.
    latestChoiceRevisionFk: foreignKey({
      name: PRACTICE_SESSION_QUESTION_STATES_LATEST_CHOICE_REVISION_FK,
      columns: [t.latestSelectedChoiceId, t.questionRevisionId],
      foreignColumns: [choices.id, choices.questionRevisionId],
    }).onDelete('restrict'),
    draftChoiceRevisionFk: foreignKey({
      name: PRACTICE_SESSION_QUESTION_STATES_DRAFT_CHOICE_REVISION_FK,
      columns: [t.draftSelectedChoiceId, t.questionRevisionId],
      foreignColumns: [choices.id, choices.questionRevisionId],
    }).onDelete('restrict'),
    draftCumulativeMsChk: check(
      'practice_session_question_states_draft_cumulative_ms_chk',
      sql`${t.draftCumulativeMs} BETWEEN 0 AND ${sql.raw(String(DAY_MS))}`,
    ),
    latestAnswerChk: check(
      PRACTICE_SESSION_QUESTION_STATES_LATEST_ANSWER_CHK,
      sql`(${t.latestIsCorrect} IS NULL) = (${t.latestAnsweredAt} IS NULL)
          AND (${t.latestSelectedChoiceId} IS NOT NULL OR ${t.latestIsCorrect} IS NOT TRUE)
          AND (${t.latestSelectedChoiceId} IS NULL OR (${t.latestIsCorrect} IS NOT NULL AND ${t.latestAnsweredAt} IS NOT NULL))`,
    ),
    draftSavedChk: check(
      PRACTICE_SESSION_QUESTION_STATES_DRAFT_SAVED_CHK,
      sql`(${t.draftSelectedChoiceId} IS NULL AND ${t.draftCumulativeMs} = 0)
          OR ${t.draftSavedAt} IS NOT NULL`,
    ),
    positionChk: check(
      'practice_session_question_states_position_chk',
      sql`${t.position} >= 0`,
    ),
    versionChk: check(
      'practice_session_question_states_version_chk',
      sql`${t.version} >= 0`,
    ),
  }),
);

// attempts
export const ATTEMPTS_SESSION_QUESTION_UQ = 'attempts_session_question_uq';
export const ATTEMPTS_SELECTED_CHOICE_QUESTION_IDX =
  'attempts_selected_choice_question_idx';
export const ATTEMPTS_SELECTED_CHOICE_QUESTION_FK =
  'attempts_selected_choice_question_fk';
export const ATTEMPTS_QUESTION_REVISION_FK = 'attempts_question_revision_fk';
export const ATTEMPTS_SELECTED_CHOICE_REVISION_FK =
  'attempts_selected_choice_revision_fk';

export const attempts = pgTable(
  'attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    practiceSessionId: uuid('practice_session_id').references(
      () => practiceSessions.id,
      {
        onDelete: 'set null',
      },
    ),
    selectedChoiceId: uuid('selected_choice_id'),
    isOmitted: boolean('is_omitted').notNull().default(false),
    isCorrect: boolean('is_correct').notNull(),
    timeSpentSeconds: integer('time_spent_seconds').notNull().default(0),
    retryOfAttemptId: uuid('retry_of_attempt_id'),
    retryOrigin: attemptRetryOriginEnum('retry_origin'),
    retrySessionId: uuid('retry_session_id'),
    // ADR-021: the revision this attempt graded (NOT NULL since 0043).
    questionRevisionId: uuid('question_revision_id').notNull(),
    answeredAt: timestamp('answered_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userAnsweredAtIdx: index('attempts_user_answered_at_idx').on(
      t.userId,
      desc(t.answeredAt),
    ),
    userQuestionAnsweredAtIdx: index(
      'attempts_user_question_answered_at_idx',
    ).on(t.userId, t.questionId, desc(t.answeredAt)),
    userIsCorrectAnsweredAtIdx: index(
      'attempts_user_is_correct_answered_at_idx',
    ).on(t.userId, t.isCorrect, desc(t.answeredAt)),
    sessionAnsweredAtIdx: index('attempts_session_answered_at_idx').on(
      t.practiceSessionId,
      desc(t.answeredAt),
    ),
    // Supports AttemptRepository.findBySessionId(sessionId, userId) ordered by answeredAt desc.
    sessionUserAnsweredAtIdx: index('attempts_session_user_answered_at_idx').on(
      t.practiceSessionId,
      t.userId,
      desc(t.answeredAt),
    ),
    questionIdIdx: index('attempts_question_id_idx').on(t.questionId),
    selectedChoiceQuestionIdx: index(ATTEMPTS_SELECTED_CHOICE_QUESTION_IDX).on(
      t.selectedChoiceId,
      t.questionId,
    ),
    retryOfAttemptIdIdx: index('attempts_retry_of_attempt_id_idx').on(
      t.retryOfAttemptId,
    ),
    // BUG-105: Prevent duplicate attempts for the same question within a session.
    // Partial unique index — only enforced when practice_session_id IS NOT NULL.
    sessionQuestionUq: uniqueIndex(ATTEMPTS_SESSION_QUESTION_UQ)
      .on(t.practiceSessionId, t.questionId)
      .where(sql`practice_session_id IS NOT NULL`),
    selectedChoiceOrOmittedCheck: check(
      'attempts_selected_choice_or_omitted_chk',
      sql`(${t.selectedChoiceId} IS NOT NULL) <> ${t.isOmitted}`,
    ),
    omittedIncorrectCheck: check(
      'attempts_omitted_incorrect_chk',
      sql`NOT ${t.isOmitted} OR ${t.isCorrect} = false`,
    ),
    selectedChoiceQuestionFk: foreignKey({
      name: ATTEMPTS_SELECTED_CHOICE_QUESTION_FK,
      columns: [t.selectedChoiceId, t.questionId],
      foreignColumns: [choices.id, choices.questionId],
    }).onDelete('restrict'),
    questionRevisionFk: foreignKey({
      name: ATTEMPTS_QUESTION_REVISION_FK,
      columns: [t.questionRevisionId, t.questionId],
      foreignColumns: [questionRevisions.id, questionRevisions.questionId],
    }).onDelete('restrict'),
    // ADR-021 phase 2a: the graded choice must belong to the bound revision.
    selectedChoiceRevisionFk: foreignKey({
      name: ATTEMPTS_SELECTED_CHOICE_REVISION_FK,
      columns: [t.selectedChoiceId, t.questionRevisionId],
      foreignColumns: [choices.id, choices.questionRevisionId],
    }).onDelete('restrict'),
  }),
);

// bookmarks (composite PK)
export const bookmarks = pgTable(
  'bookmarks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.questionId] }),
    userCreatedAtIdx: index('bookmarks_user_created_at_idx').on(
      t.userId,
      desc(t.createdAt),
    ),
    questionIdIdx: index('bookmarks_question_id_idx').on(t.questionId),
  }),
);

export const questionFeedback = pgTable(
  'question_feedback',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    attemptId: uuid('attempt_id').references(() => attempts.id, {
      onDelete: 'set null',
    }),
    practiceSessionId: uuid('practice_session_id').references(
      () => practiceSessions.id,
      { onDelete: 'set null' },
    ),
    kind: questionFeedbackKindEnum('kind').notNull(),
    rating: questionFeedbackRatingEnum('rating'),
    category: questionFeedbackCategoryEnum('category'),
    comment: text('comment'),
    idempotencyKey: uuid('idempotency_key'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userCreatedAtIdx: index('question_feedback_user_created_at_idx').on(
      t.userId,
      desc(t.createdAt),
      desc(t.id),
    ),
    questionCreatedAtIdx: index('question_feedback_question_created_at_idx').on(
      t.questionId,
      desc(t.createdAt),
      desc(t.id),
    ),
    attemptCreatedAtIdx: index('question_feedback_attempt_created_at_idx').on(
      t.attemptId,
      desc(t.createdAt),
      desc(t.id),
    ),
    practiceSessionCreatedAtIdx: index(
      'question_feedback_practice_session_created_at_idx',
    ).on(t.practiceSessionId, desc(t.createdAt), desc(t.id)),
    ratingUserQuestionCreatedAtIdx: index(
      'question_feedback_rating_user_question_created_at_idx',
    )
      .on(t.userId, t.questionId, desc(t.createdAt), desc(t.id))
      .where(sql`${t.kind} = 'rating'`),
    kindCreatedAtIdx: index('question_feedback_kind_created_at_idx').on(
      t.kind,
      desc(t.createdAt),
      desc(t.id),
    ),
    userKindIdempotencyKeyUq: uniqueIndex(
      'question_feedback_user_kind_idempotency_key_uq',
    ).on(t.userId, t.kind, t.idempotencyKey),
    kindShapeCheck: check(
      'question_feedback_kind_shape_chk',
      // Rating NULL is a valid append-only retraction event.
      sql`(${t.kind} = 'rating' AND ${t.category} IS NULL AND ${t.comment} IS NULL)
          OR (${t.kind} = 'report' AND ${t.category} IS NOT NULL AND ${t.rating} IS NULL)`,
    ),
    commentLengthCheck: check(
      'question_feedback_comment_len_chk',
      sql`${t.comment} IS NULL OR char_length(${t.comment}) <= 2000`,
    ),
  }),
);

/**
 * RELATIONS
 */

export const usersRelations = relations(users, ({ one, many }) => ({
  stripeCustomer: one(stripeCustomers, {
    fields: [users.id],
    references: [stripeCustomers.userId],
  }),
  stripeSubscription: one(stripeSubscriptions, {
    fields: [users.id],
    references: [stripeSubscriptions.userId],
  }),
  sessions: many(practiceSessions),
  attempts: many(attempts),
  bookmarks: many(bookmarks),
  feedback: many(questionFeedback),
}));

export const questionsRelations = relations(questions, ({ one, many }) => ({
  // ADR-021: the revision new reads show.
  currentRevision: one(questionRevisions, {
    fields: [questions.currentRevisionId],
    references: [questionRevisions.id],
  }),
  // No `choices` relation: a question's choices belong to its revisions, so
  // they are read through one (`currentRevision` or a bound revision).
  questionTags: many(questionTags),
  attempts: many(attempts),
  bookmarks: many(bookmarks),
  feedback: many(questionFeedback),
  practiceSessionQuestionStates: many(practiceSessionQuestionStates),
}));

export const choicesRelations = relations(choices, ({ one }) => ({
  question: one(questions, {
    fields: [choices.questionId],
    references: [questions.id],
  }),
  questionRevision: one(questionRevisions, {
    fields: [choices.questionRevisionId],
    references: [questionRevisions.id],
  }),
}));

export const questionRevisionsRelations = relations(
  questionRevisions,
  ({ many }) => ({
    choices: many(choices),
  }),
);

export const tagsRelations = relations(tags, ({ many }) => ({
  questionTags: many(questionTags),
}));

export const questionTagsRelations = relations(questionTags, ({ one }) => ({
  question: one(questions, {
    fields: [questionTags.questionId],
    references: [questions.id],
  }),
  tag: one(tags, {
    fields: [questionTags.tagId],
    references: [tags.id],
  }),
}));

export const practiceSessionsRelations = relations(
  practiceSessions,
  ({ one, many }) => ({
    user: one(users, {
      fields: [practiceSessions.userId],
      references: [users.id],
    }),
    questionStates: many(practiceSessionQuestionStates),
    attempts: many(attempts),
    feedback: many(questionFeedback),
  }),
);

export const practiceSessionQuestionStatesRelations = relations(
  practiceSessionQuestionStates,
  ({ one }) => ({
    practiceSession: one(practiceSessions, {
      fields: [practiceSessionQuestionStates.practiceSessionId],
      references: [practiceSessions.id],
    }),
    question: one(questions, {
      fields: [practiceSessionQuestionStates.questionId],
      references: [questions.id],
    }),
    latestSelectedChoice: one(choices, {
      fields: [practiceSessionQuestionStates.latestSelectedChoiceId],
      references: [choices.id],
    }),
    draftSelectedChoice: one(choices, {
      fields: [practiceSessionQuestionStates.draftSelectedChoiceId],
      references: [choices.id],
    }),
  }),
);

export const attemptsRelations = relations(attempts, ({ one, many }) => ({
  user: one(users, {
    fields: [attempts.userId],
    references: [users.id],
  }),
  question: one(questions, {
    fields: [attempts.questionId],
    references: [questions.id],
  }),
  session: one(practiceSessions, {
    fields: [attempts.practiceSessionId],
    references: [practiceSessions.id],
  }),
  selectedChoice: one(choices, {
    fields: [attempts.selectedChoiceId],
    references: [choices.id],
  }),
  feedback: many(questionFeedback),
}));

export const bookmarksRelations = relations(bookmarks, ({ one }) => ({
  user: one(users, {
    fields: [bookmarks.userId],
    references: [users.id],
  }),
  question: one(questions, {
    fields: [bookmarks.questionId],
    references: [questions.id],
  }),
}));

export const questionFeedbackRelations = relations(
  questionFeedback,
  ({ one }) => ({
    user: one(users, {
      fields: [questionFeedback.userId],
      references: [users.id],
    }),
    question: one(questions, {
      fields: [questionFeedback.questionId],
      references: [questions.id],
    }),
    attempt: one(attempts, {
      fields: [questionFeedback.attemptId],
      references: [attempts.id],
    }),
    practiceSession: one(practiceSessions, {
      fields: [questionFeedback.practiceSessionId],
      references: [practiceSessions.id],
    }),
  }),
);

/**
 * EXPORTED TS TYPES
 */
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type StripeCustomer = typeof stripeCustomers.$inferSelect;
export type NewStripeCustomer = typeof stripeCustomers.$inferInsert;

export type StripeSubscription = typeof stripeSubscriptions.$inferSelect;
export type NewStripeSubscription = typeof stripeSubscriptions.$inferInsert;

export type StripeEvent = typeof stripeEvents.$inferSelect;
export type NewStripeEvent = typeof stripeEvents.$inferInsert;

export type ClerkEvent = typeof clerkEvents.$inferSelect;
export type NewClerkEvent = typeof clerkEvents.$inferInsert;

export type DeletedClerkUser = typeof deletedClerkUsers.$inferSelect;
export type NewDeletedClerkUser = typeof deletedClerkUsers.$inferInsert;

export type PendingStripeCancellation =
  typeof pendingStripeCancellations.$inferSelect;
export type NewPendingStripeCancellation =
  typeof pendingStripeCancellations.$inferInsert;

export type Question = typeof questions.$inferSelect;
export type NewQuestion = typeof questions.$inferInsert;

export type QuestionRevision = typeof questionRevisions.$inferSelect;

export type Choice = typeof choices.$inferSelect;
export type NewChoice = typeof choices.$inferInsert;

export type Tag = typeof tags.$inferSelect;
export type NewTag = typeof tags.$inferInsert;

export type QuestionTag = typeof questionTags.$inferSelect;
export type NewQuestionTag = typeof questionTags.$inferInsert;

export type PracticeSession = typeof practiceSessions.$inferSelect;
export type NewPracticeSession = typeof practiceSessions.$inferInsert;
export type PracticeSessionQuestionState =
  typeof practiceSessionQuestionStates.$inferSelect;
export type NewPracticeSessionQuestionState =
  typeof practiceSessionQuestionStates.$inferInsert;

export type Attempt = typeof attempts.$inferSelect;
export type NewAttempt = typeof attempts.$inferInsert;

export type Bookmark = typeof bookmarks.$inferSelect;
export type NewBookmark = typeof bookmarks.$inferInsert;

export type QuestionFeedback = typeof questionFeedback.$inferSelect;
export type NewQuestionFeedback = typeof questionFeedback.$inferInsert;
