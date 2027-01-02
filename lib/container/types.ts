import type { BillingControllerDeps } from '@/src/adapters/controllers/billing-controller';
import type { BookmarkControllerDeps } from '@/src/adapters/controllers/bookmark-controller';
import type { PracticeControllerDeps } from '@/src/adapters/controllers/practice-controller';
import type { QuestionControllerDeps } from '@/src/adapters/controllers/question-controller';
import type { QuestionFeedbackControllerDeps } from '@/src/adapters/controllers/question-feedback-controller';
import type { QuestionViewControllerDeps } from '@/src/adapters/controllers/question-view-controller';
import type { ReviewControllerDeps } from '@/src/adapters/controllers/review-controller';
import type { StatsControllerDeps } from '@/src/adapters/controllers/stats-controller';
import type { StripeWebhookDeps } from '@/src/adapters/controllers/stripe-webhook-controller';
import type { TagControllerDeps } from '@/src/adapters/controllers/tag-controller';
import type { StripeCallBudget } from '@/src/adapters/gateways/stripe/stripe-call-budget';
import type { StripeRequestClient } from '@/src/adapters/gateways/stripe/stripe-request-client';
import type { SignedOutReader } from '@/src/adapters/jobs/preview-login-check';
import type { ScheduledWorkflows } from '@/src/adapters/jobs/scheduled-checks';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';
import type {
  AuthGateway,
  PaymentGateway,
  RateLimiter,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { OperationalAlerts } from '@/src/application/ports/operational-alerts';
import type {
  AttemptRepository,
  BookmarkRepository,
  ClerkEventRepository,
  DeletedClerkUserRepository,
  IdempotencyKeyRepository,
  PendingStripeCustomerCleanupRepository,
  PracticeSessionRepository,
  QuestionFeedbackRepository,
  QuestionRepository,
  RenewalConsentRecordRepository,
  RenewalNoticeDeliveryRepository,
  StripeCustomerRepository,
  StripeEventRepository,
  StripeReconcileRunRepository,
  SubscriptionRepository,
  TagRepository,
  TrialPaymentMethodSetupOperationRepository,
  UserRepository,
} from '@/src/application/ports/repositories';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import type { TransactionalEmailGateway } from '@/src/application/ports/transactional-email-gateway';
import type { TrialOfferSigner } from '@/src/application/ports/trial-offer-signer';
import type {
  CheckEntitlementUseCase,
  CheckTrialCardSetupUseCase,
  CheckTrialSavedCardUseCase,
  CountAvailableQuestionsByStatusUseCase,
  CountAvailableQuestionsUseCase,
  CreateCheckoutSessionUseCase,
  CreatePortalSessionUseCase,
  CreateTrialPaymentMethodSetupSessionUseCase,
  DiscardPracticeSessionUseCase,
  DispatchRenewalNoticeDeliveryUseCase,
  EndPracticeSessionUseCase,
  FinalizeExamAnswersUseCase,
  GetAttemptedQuestionsUseCase,
  GetBookmarkQuestionIdsUseCase,
  GetBookmarkStatusUseCase,
  GetBookmarksUseCase,
  GetCompletedSessionQuestionsWithFeedbackUseCase,
  GetIncompletePracticeSessionUseCase,
  GetNextQuestionUseCase,
  GetPracticeSessionReviewUseCase,
  GetPracticeSessionSummaryUseCase,
  GetPracticeSessionTimingUseCase,
  GetPreviousAttemptUseCase,
  GetQuestionForViewUseCase,
  GetQuestionRatingUseCase,
  GetSessionHistoryUseCase,
  GetUserStatsUseCase,
  PruneRenewalConsentsUseCase,
  QuoteTrialOfferUseCase,
  RateQuestionUseCase,
  RecordRenewalConsentUseCase,
  RecordRenewalNoticeProviderOutcomeUseCase,
  RequeueRenewalNoticeDeliveryUseCase,
  SaveExamDraftAnswerUseCase,
  SendDueRenewalNoticesUseCase,
  SetBookmarkUseCase,
  SetPracticeSessionQuestionMarkUseCase,
  StartPracticeSessionUseCase,
  SubmitAnswerUseCase,
  SubmitQuestionReportUseCase,
} from '@/src/application/use-cases';
import type { env } from '../env';
import type { logger } from '../logger';

export type ContainerPrimitives = {
  db: DrizzleDb;
  env: typeof env;
  logger: typeof logger;
  getStripe: () => StripeRequestClient;
  stripeBudget?: StripeCallBudget | undefined;
  now: () => Date;
  sha256Hasher: Sha256Hasher;
};

/**
 * What the use cases and controllers take from the primitives. They only hand
 * the database on to the repositories, so a page test can wire them the same
 * way with its data in memory.
 */
export type ServerPrimitives<TDb = DrizzleDb> = {
  db: {
    transaction: <T>(
      action: (tx: TDb) => Promise<T>,
      config?: Parameters<DrizzleDb['transaction']>[1],
    ) => Promise<T>;
  };
  env: Pick<typeof env, 'NEXT_PUBLIC_APP_URL'>;
  logger: Logger;
  now: () => Date;
};

export type StripePriceIds = {
  monthly: string;
  annual: string;
};

export type RepositoryFactories<TDb = DrizzleDb> = {
  createAttemptRepository: (dbOverride?: TDb) => AttemptRepository;
  createBookmarkRepository: (dbOverride?: TDb) => BookmarkRepository;
  createClerkEventRepository: (dbOverride?: TDb) => ClerkEventRepository;
  createDeletedClerkUserRepository: (
    dbOverride?: TDb,
  ) => DeletedClerkUserRepository;
  createIdempotencyKeyRepository: (
    dbOverride?: TDb,
  ) => IdempotencyKeyRepository;
  createPendingStripeCustomerCleanupRepository: (
    dbOverride?: TDb,
  ) => PendingStripeCustomerCleanupRepository;
  createStripeReconcileRunRepository: (
    dbOverride?: TDb,
  ) => StripeReconcileRunRepository;
  createPracticeSessionRepository: (
    dbOverride?: TDb,
  ) => PracticeSessionRepository;
  createQuestionFeedbackRepository: (
    dbOverride?: TDb,
  ) => QuestionFeedbackRepository;
  createQuestionRepository: (dbOverride?: TDb) => QuestionRepository;
  createRenewalConsentRecordRepository: (
    dbOverride?: TDb,
  ) => RenewalConsentRecordRepository;
  createRenewalNoticeDeliveryRepository: (
    dbOverride?: TDb,
  ) => RenewalNoticeDeliveryRepository;
  createTagRepository: (dbOverride?: TDb) => TagRepository;
  createTrialPaymentMethodSetupOperationRepository: (
    dbOverride?: TDb,
  ) => TrialPaymentMethodSetupOperationRepository;
  createSubscriptionRepository: (dbOverride?: TDb) => SubscriptionRepository;
  createStripeCustomerRepository: (
    dbOverride?: TDb,
  ) => StripeCustomerRepository;
  createStripeEventRepository: (dbOverride?: TDb) => StripeEventRepository;
  createUserRepository: (dbOverride?: TDb) => UserRepository;
};

export type GatewayFactories = {
  createAuthGateway: () => AuthGateway;
  createOperationalAlerts: () => OperationalAlerts;
  createScheduledWorkflows: () => ScheduledWorkflows;
  createSignedOutReader: () => SignedOutReader;
  createPaymentGateway: () => PaymentGateway;
  createRateLimiter: () => RateLimiter;
  createSha256Hasher: () => Sha256Hasher;
  createTransactionalEmailGateway: () => TransactionalEmailGateway;
  createTrialOfferSigner: () => TrialOfferSigner;
  createResendWebhookVerifier: () => (
    rawBody: string,
    headers: Headers,
  ) => unknown;
};

export type UseCaseFactories = {
  createCheckEntitlementUseCase: () => CheckEntitlementUseCase;
  createCheckTrialCardSetupUseCase: () => CheckTrialCardSetupUseCase;
  createCheckTrialSavedCardUseCase: () => CheckTrialSavedCardUseCase;
  createCheckoutSessionUseCase: () => CreateCheckoutSessionUseCase;
  createPortalSessionUseCase: () => CreatePortalSessionUseCase;
  createQuoteTrialOfferUseCase: () => QuoteTrialOfferUseCase;
  createTrialPaymentMethodSetupSessionUseCase: () => CreateTrialPaymentMethodSetupSessionUseCase;
  createDispatchRenewalNoticeDeliveryUseCase: () => DispatchRenewalNoticeDeliveryUseCase;
  createRecordRenewalNoticeProviderOutcomeUseCase: () => RecordRenewalNoticeProviderOutcomeUseCase;
  createRequeueRenewalNoticeDeliveryUseCase: () => RequeueRenewalNoticeDeliveryUseCase;
  createSendDueRenewalNoticesUseCase: () => SendDueRenewalNoticesUseCase;
  createRecordRenewalConsentUseCase: () => RecordRenewalConsentUseCase;
  createPruneRenewalConsentsUseCase: () => PruneRenewalConsentsUseCase;
  createCountAvailableQuestionsUseCase: () => CountAvailableQuestionsUseCase;
  createCountAvailableQuestionsByStatusUseCase: () => CountAvailableQuestionsByStatusUseCase;
  createDiscardPracticeSessionUseCase: () => DiscardPracticeSessionUseCase;
  createEndPracticeSessionUseCase: () => EndPracticeSessionUseCase;
  createFinalizeExamAnswersUseCase: () => FinalizeExamAnswersUseCase;
  createSaveExamDraftAnswerUseCase: () => SaveExamDraftAnswerUseCase;
  createGetNextQuestionUseCase: () => GetNextQuestionUseCase;
  createGetPreviousAttemptUseCase: () => GetPreviousAttemptUseCase;
  createGetQuestionForViewUseCase: () => GetQuestionForViewUseCase;
  createGetQuestionRatingUseCase: () => GetQuestionRatingUseCase;
  createRateQuestionUseCase: () => RateQuestionUseCase;
  createSubmitQuestionReportUseCase: () => SubmitQuestionReportUseCase;
  createGetBookmarksUseCase: () => GetBookmarksUseCase;
  createGetBookmarkQuestionIdsUseCase: () => GetBookmarkQuestionIdsUseCase;
  createGetBookmarkStatusUseCase: () => GetBookmarkStatusUseCase;
  createGetAttemptedQuestionsUseCase: () => GetAttemptedQuestionsUseCase;
  createGetIncompletePracticeSessionUseCase: () => GetIncompletePracticeSessionUseCase;
  createGetCompletedSessionQuestionsWithFeedbackUseCase: () => GetCompletedSessionQuestionsWithFeedbackUseCase;
  createGetPracticeSessionReviewUseCase: () => GetPracticeSessionReviewUseCase;
  createGetPracticeSessionSummaryUseCase: () => GetPracticeSessionSummaryUseCase;
  createGetPracticeSessionTimingUseCase: () => GetPracticeSessionTimingUseCase;
  createGetSessionHistoryUseCase: () => GetSessionHistoryUseCase;
  createGetUserStatsUseCase: () => GetUserStatsUseCase;
  createSetPracticeSessionQuestionMarkUseCase: () => SetPracticeSessionQuestionMarkUseCase;
  createStartPracticeSessionUseCase: () => StartPracticeSessionUseCase;
  createSubmitAnswerUseCase: () => SubmitAnswerUseCase;
  createSetBookmarkUseCase: () => SetBookmarkUseCase;
};

export type ControllerFactories = {
  createStripeWebhookDeps: () => StripeWebhookDeps;
  createQuestionControllerDeps: () => QuestionControllerDeps;
  createQuestionViewControllerDeps: () => QuestionViewControllerDeps;
  createBillingControllerDeps: () => BillingControllerDeps;
  createBookmarkControllerDeps: () => BookmarkControllerDeps;
  createQuestionFeedbackControllerDeps: () => QuestionFeedbackControllerDeps;
  createPracticeControllerDeps: () => PracticeControllerDeps;
  createReviewControllerDeps: () => ReviewControllerDeps;
  createStatsControllerDeps: () => StatsControllerDeps;
  createTagControllerDeps: () => TagControllerDeps;
};

export type ContainerOverrides = {
  primitives?: Partial<ContainerPrimitives>;
  repositories?: Partial<RepositoryFactories>;
  gateways?: Partial<GatewayFactories>;
  useCases?: Partial<UseCaseFactories>;
  controllers?: Partial<ControllerFactories>;
};
