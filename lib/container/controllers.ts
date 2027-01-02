import type {
  ControllerFactories,
  GatewayFactories,
  RepositoryFactories,
  ServerPrimitives,
  UseCaseFactories,
} from './types';

export function createControllerFactories<TDb>(input: {
  primitives: ServerPrimitives<TDb>;
  repositories: RepositoryFactories<TDb>;
  gateways: GatewayFactories;
  useCases: UseCaseFactories;
  getSessionClerkUserId: () => Promise<string | null>;
}): ControllerFactories {
  const {
    primitives,
    repositories,
    gateways,
    useCases,
    getSessionClerkUserId,
  } = input;

  return {
    createStripeWebhookDeps: () => ({
      paymentGateway: gateways.createPaymentGateway(),
      operationalAlerts: gateways.createOperationalAlerts(),
      subscriptionVersions: repositories.createSubscriptionRepository(),
      logger: primitives.logger,
      now: primitives.now,
      appUrl: primitives.env.NEXT_PUBLIC_APP_URL,
      sha256Hasher: gateways.createSha256Hasher(),
      dispatchRenewalNoticeDelivery:
        useCases.createDispatchRenewalNoticeDeliveryUseCase(),
      transaction: async (fn) =>
        primitives.db.transaction(async (tx) =>
          fn({
            stripeEvents: repositories.createStripeEventRepository(tx),
            subscriptions: repositories.createSubscriptionRepository(tx),
            stripeCustomers: repositories.createStripeCustomerRepository(tx),
            trialPaymentMethodSetupOperations:
              repositories.createTrialPaymentMethodSetupOperationRepository(tx),
            renewalConsentRecords:
              repositories.createRenewalConsentRecordRepository(tx),
            renewalNoticeDeliveries:
              repositories.createRenewalNoticeDeliveryRepository(tx),
            users: repositories.createUserRepository(tx),
          }),
        ),
    }),
    createQuestionControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      logger: primitives.logger,
      rateLimiter: gateways.createRateLimiter(),
      idempotencyKeyRepository: repositories.createIdempotencyKeyRepository(),
      now: primitives.now,
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      getNextQuestionUseCase: useCases.createGetNextQuestionUseCase(),
      submitAnswerUseCase: useCases.createSubmitAnswerUseCase(),
    }),
    createQuestionViewControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      logger: primitives.logger,
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      getQuestionForViewUseCase: useCases.createGetQuestionForViewUseCase(),
      getPreviousAttemptUseCase: useCases.createGetPreviousAttemptUseCase(),
    }),
    createBillingControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      logger: primitives.logger,
      createCheckoutSessionUseCase: useCases.createCheckoutSessionUseCase(),
      createPortalSessionUseCase: useCases.createPortalSessionUseCase(),
      createTrialPaymentMethodSetupSessionUseCase:
        useCases.createTrialPaymentMethodSetupSessionUseCase(),
      idempotencyKeyRepository: repositories.createIdempotencyKeyRepository(),
      rateLimiter: gateways.createRateLimiter(),
      getClerkUserId: getSessionClerkUserId,
      appUrl: primitives.env.NEXT_PUBLIC_APP_URL,
      now: primitives.now,
    }),
    createBookmarkControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      logger: primitives.logger,
      rateLimiter: gateways.createRateLimiter(),
      idempotencyKeyRepository: repositories.createIdempotencyKeyRepository(),
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      setBookmarkUseCase: useCases.createSetBookmarkUseCase(),
      getBookmarksUseCase: useCases.createGetBookmarksUseCase(),
      getBookmarkQuestionIdsUseCase:
        useCases.createGetBookmarkQuestionIdsUseCase(),
      getBookmarkStatusUseCase: useCases.createGetBookmarkStatusUseCase(),
      now: primitives.now,
    }),
    createQuestionFeedbackControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      logger: primitives.logger,
      rateLimiter: gateways.createRateLimiter(),
      idempotencyKeyRepository: repositories.createIdempotencyKeyRepository(),
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      rateQuestionUseCase: useCases.createRateQuestionUseCase(),
      getQuestionRatingUseCase: useCases.createGetQuestionRatingUseCase(),
      submitQuestionReportUseCase: useCases.createSubmitQuestionReportUseCase(),
      now: primitives.now,
    }),
    createPracticeControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      logger: primitives.logger,
      rateLimiter: gateways.createRateLimiter(),
      idempotencyKeyRepository: repositories.createIdempotencyKeyRepository(),
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      getIncompletePracticeSessionUseCase:
        useCases.createGetIncompletePracticeSessionUseCase(),
      getCompletedSessionQuestionsWithFeedbackUseCase:
        useCases.createGetCompletedSessionQuestionsWithFeedbackUseCase(),
      getPracticeSessionReviewUseCase:
        useCases.createGetPracticeSessionReviewUseCase(),
      getPracticeSessionSummaryUseCase:
        useCases.createGetPracticeSessionSummaryUseCase(),
      getPracticeSessionTimingUseCase:
        useCases.createGetPracticeSessionTimingUseCase(),
      getSessionHistoryUseCase: useCases.createGetSessionHistoryUseCase(),
      setPracticeSessionQuestionMarkUseCase:
        useCases.createSetPracticeSessionQuestionMarkUseCase(),
      countAvailableQuestionsUseCase:
        useCases.createCountAvailableQuestionsUseCase(),
      countAvailableQuestionsByStatusUseCase:
        useCases.createCountAvailableQuestionsByStatusUseCase(),
      startPracticeSessionUseCase: useCases.createStartPracticeSessionUseCase(),
      discardPracticeSessionUseCase:
        useCases.createDiscardPracticeSessionUseCase(),
      endPracticeSessionUseCase: useCases.createEndPracticeSessionUseCase(),
      finalizeExamAnswersUseCase: useCases.createFinalizeExamAnswersUseCase(),
      saveExamDraftAnswerUseCase: useCases.createSaveExamDraftAnswerUseCase(),
      now: primitives.now,
    }),
    createReviewControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      getAttemptedQuestionsUseCase:
        useCases.createGetAttemptedQuestionsUseCase(),
    }),
    createStatsControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      getUserStatsUseCase: useCases.createGetUserStatsUseCase(),
    }),
    createTagControllerDeps: () => ({
      authGateway: gateways.createAuthGateway(),
      checkEntitlementUseCase: useCases.createCheckEntitlementUseCase(),
      tagRepository: repositories.createTagRepository(),
      logger: primitives.logger,
    }),
  };
}
