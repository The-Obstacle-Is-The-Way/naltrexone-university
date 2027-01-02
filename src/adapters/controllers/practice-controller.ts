// WHY large-file: this controller is the server-side facade for the practice use-case cluster; splitting it would hide shared auth/rate-limit/action-result conventions. The actions a browser calls are thin wrappers in practice-actions.ts (BUG-324).
import 'server-only';

import { createDepsResolver, loadAppContainer } from '@/lib/controller-helpers';
import {
  EXAM_DRAFT_SAVE_RATE_LIMIT,
  PRACTICE_SESSION_MUTATION_RATE_LIMIT,
  START_PRACTICE_SESSION_RATE_LIMIT,
} from '@/src/adapters/shared/rate-limits';
import { ApplicationError } from '@/src/application/errors';
import type {
  AuthGateway,
  RateLimiter,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { IdempotencyKeyRepository } from '@/src/application/ports/repositories';
import type {
  CountAvailableQuestionsByStatusInput,
  CountAvailableQuestionsByStatusOutput,
  CountAvailableQuestionsInput,
  CountAvailableQuestionsOutput,
  DiscardPracticeSessionInput,
  DiscardPracticeSessionOutput,
  EndPracticeSessionInput,
  EndPracticeSessionOutput,
  FinalizeExamAnswersInput,
  FinalizeExamAnswersOutput,
  GetCompletedSessionQuestionsWithFeedbackInput,
  GetCompletedSessionQuestionsWithFeedbackOutput,
  GetIncompletePracticeSessionInput,
  GetIncompletePracticeSessionOutput,
  GetPracticeSessionReviewInput,
  GetPracticeSessionReviewOutput,
  GetPracticeSessionSummaryInput,
  GetPracticeSessionSummaryOutput,
  GetPracticeSessionTimingInput,
  GetPracticeSessionTimingOutput,
  GetSessionHistoryInput,
  GetSessionHistoryOutput,
  SaveExamDraftAnswerInput,
  SaveExamDraftAnswerOutput as SaveExamDraftAnswerUseCaseOutput,
  SetPracticeSessionQuestionMarkInput,
  SetPracticeSessionQuestionMarkOutput,
  StartPracticeSessionInput,
  StartPracticeSessionOutput,
} from '@/src/application/use-cases';
import { createAction } from './create-action';
import type { SaveExamDraftAnswerOutput } from './practice-schemas';
import {
  CountAvailableQuestionsByStatusInputSchema,
  CountAvailableQuestionsByStatusOutputSchema,
  CountAvailableQuestionsInputSchema,
  CountAvailableQuestionsOutputSchema,
  DiscardPracticeSessionInputSchema,
  DiscardPracticeSessionOutputSchema,
  EmptyInputSchema,
  EndPracticeSessionInputSchema,
  EndPracticeSessionOutputSchema,
  FinalizeExamAnswersInputSchema,
  FinalizeExamAnswersOutputSchema,
  GetCompletedSessionQuestionsWithFeedbackInputSchema,
  GetIncompletePracticeSessionOutputSchema,
  GetPracticeSessionReviewInputSchema,
  GetPracticeSessionSummaryInputSchema,
  GetPracticeSessionTimingInputSchema,
  GetSessionHistoryInputSchema,
  PracticeSessionSummaryOutputSchema,
  PracticeSessionTimingOutputSchema,
  SaveExamDraftAnswerInputSchema,
  SaveExamDraftAnswerOutputSchema,
  SetPracticeSessionQuestionMarkInputSchema,
  SetPracticeSessionQuestionMarkOutputSchema,
  StartPracticeSessionInputSchema,
  StartPracticeSessionOutputSchema,
} from './practice-schemas';
import type { CheckEntitlementUseCase } from './require-entitled-user-id';
import { requireEntitledUserId } from './require-entitled-user-id';
import { executeIdempotent } from './shared/execute-idempotent';
import {
  IdempotentActionNames,
  shouldCacheQuestionMarkError,
  shouldCacheStartPracticeSessionError,
} from './shared/idempotency-error-policy';
import {
  shouldCachePracticeSessionLifecycleError,
  shouldCachePracticeSessionStateWriteError,
} from './shared/practice-session-idempotency-policy';

export type {
  CountAvailableQuestionsByStatusOutput,
  CountAvailableQuestionsOutput,
  DiscardPracticeSessionOutput,
  EndPracticeSessionOutput,
  FinalizeExamAnswersOutput,
  GetCompletedSessionQuestionsWithFeedbackOutput,
  GetIncompletePracticeSessionOutput,
  GetPracticeSessionReviewOutput,
  GetPracticeSessionSummaryOutput,
  GetSessionHistoryOutput,
  SetPracticeSessionQuestionMarkOutput,
  StartPracticeSessionOutput,
} from '@/src/application/use-cases';
export type { SaveExamDraftAnswerOutput } from './practice-schemas';

export type PracticeControllerDeps = {
  authGateway: AuthGateway;
  logger: Logger;
  rateLimiter: RateLimiter;
  idempotencyKeyRepository: IdempotencyKeyRepository;
  checkEntitlementUseCase: CheckEntitlementUseCase;
  getIncompletePracticeSessionUseCase: {
    execute: (
      input: GetIncompletePracticeSessionInput,
    ) => Promise<GetIncompletePracticeSessionOutput>;
  };
  getCompletedSessionQuestionsWithFeedbackUseCase: {
    execute: (
      input: GetCompletedSessionQuestionsWithFeedbackInput,
    ) => Promise<GetCompletedSessionQuestionsWithFeedbackOutput>;
  };
  startPracticeSessionUseCase: {
    execute: (
      input: StartPracticeSessionInput,
    ) => Promise<StartPracticeSessionOutput>;
  };
  countAvailableQuestionsUseCase: {
    execute: (
      input: CountAvailableQuestionsInput,
    ) => Promise<CountAvailableQuestionsOutput>;
  };
  countAvailableQuestionsByStatusUseCase: {
    execute: (
      input: CountAvailableQuestionsByStatusInput,
    ) => Promise<CountAvailableQuestionsByStatusOutput>;
  };
  discardPracticeSessionUseCase: {
    execute: (
      input: DiscardPracticeSessionInput,
    ) => Promise<DiscardPracticeSessionOutput>;
  };
  endPracticeSessionUseCase: {
    execute: (
      input: EndPracticeSessionInput,
    ) => Promise<EndPracticeSessionOutput>;
  };
  finalizeExamAnswersUseCase: {
    execute: (
      input: FinalizeExamAnswersInput,
    ) => Promise<FinalizeExamAnswersOutput>;
  };
  saveExamDraftAnswerUseCase: {
    execute: (
      input: SaveExamDraftAnswerInput,
    ) => Promise<SaveExamDraftAnswerUseCaseOutput>;
  };
  getPracticeSessionReviewUseCase: {
    execute: (
      input: GetPracticeSessionReviewInput,
    ) => Promise<GetPracticeSessionReviewOutput>;
  };
  getPracticeSessionSummaryUseCase: {
    execute: (
      input: GetPracticeSessionSummaryInput,
    ) => Promise<GetPracticeSessionSummaryOutput>;
  };
  getPracticeSessionTimingUseCase: {
    execute: (
      input: GetPracticeSessionTimingInput,
    ) => Promise<GetPracticeSessionTimingOutput>;
  };
  getSessionHistoryUseCase: {
    execute: (
      input: GetSessionHistoryInput,
    ) => Promise<GetSessionHistoryOutput>;
  };
  setPracticeSessionQuestionMarkUseCase: {
    execute: (
      input: SetPracticeSessionQuestionMarkInput,
    ) => Promise<SetPracticeSessionQuestionMarkOutput>;
  };
  now: () => Date;
};

type PracticeControllerContainer = {
  createPracticeControllerDeps: () => PracticeControllerDeps;
};

const getDeps = createDepsResolver<
  PracticeControllerDeps,
  PracticeControllerContainer
>((container) => container.createPracticeControllerDeps(), loadAppContainer);

function serializeSaveExamDraftAnswerOutput(
  output: SaveExamDraftAnswerUseCaseOutput,
): SaveExamDraftAnswerOutput {
  // Named fields, not a spread: the item's bound revision is internal
  // (ADR-021), and the output schema is strict.
  return {
    questionId: output.questionId,
    markedForReview: output.markedForReview,
    latestSelectedChoiceId: output.latestSelectedChoiceId,
    latestIsCorrect: output.latestIsCorrect,
    latestAnsweredAt: output.latestAnsweredAt?.toISOString() ?? null,
    draftSelectedChoiceId: output.draftSelectedChoiceId,
    draftSavedAt: output.draftSavedAt?.toISOString() ?? null,
    draftCumulativeMs: output.draftCumulativeMs,
  };
}

async function enforceRateLimit(input: {
  rateLimiter: RateLimiter;
  key: string;
  policy: { readonly limit: number; readonly windowMs: number };
  message: (retryAfterSeconds: number) => string;
}): Promise<void> {
  const rate = await input.rateLimiter.limit({
    key: input.key,
    ...input.policy,
  });
  if (!rate.success) {
    throw new ApplicationError(
      'RATE_LIMITED',
      input.message(rate.retryAfterSeconds),
    );
  }
}

function mutationBeforeExecute(
  action: string,
  userId: string,
  deps: Pick<PracticeControllerDeps, 'rateLimiter'>,
): () => Promise<void> {
  return () =>
    enforceRateLimit({
      rateLimiter: deps.rateLimiter,
      key: `${action}:${userId}`,
      policy: PRACTICE_SESSION_MUTATION_RATE_LIMIT,
      message: (retryAfterSeconds) =>
        `Too many session mutations. Try again in ${retryAfterSeconds}s.`,
    });
}

export const startPracticeSession = createAction({
  action: 'startPracticeSession',
  schema: StartPracticeSessionInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const { mode, count, tagSlugs, difficulties, statuses, idempotencyKey } =
      input;

    async function createNewSession(): Promise<StartPracticeSessionOutput> {
      return d.startPracticeSessionUseCase.execute({
        userId,
        mode,
        count,
        tagSlugs,
        difficulties,
        statuses,
      });
    }

    return executeIdempotent({
      d,
      userId,
      action: IdempotentActionNames.StartPracticeSession,
      idempotencyKey,
      outputSchema: StartPracticeSessionOutputSchema,
      beforeExecute: () =>
        enforceRateLimit({
          rateLimiter: d.rateLimiter,
          key: `${IdempotentActionNames.StartPracticeSession}:${userId}`,
          policy: START_PRACTICE_SESSION_RATE_LIMIT,
          message: (retryAfterSeconds) =>
            `Too many session starts. Try again in ${retryAfterSeconds}s.`,
        }),
      // Abort claims for transient failures so the client's preserved key
      // re-executes instead of replaying a poisoned error; cache only the
      // determinate outcomes in the start policy's vetted set.
      shouldCacheError: shouldCacheStartPracticeSessionError,
      outcomeStoreFailurePolicy: 'cache-error-and-throw',
      execute: createNewSession,
    });
  },
});

export const countAvailableQuestions = createAction({
  action: 'countAvailableQuestions',
  schema: CountAvailableQuestionsInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const output = await d.countAvailableQuestionsUseCase.execute({
      userId,
      tagSlugs: input.tagSlugs,
      difficulties: input.difficulties,
      statuses: input.statuses,
    });

    return CountAvailableQuestionsOutputSchema.parse(output);
  },
});

export const countAvailableQuestionsByStatus = createAction({
  action: 'countAvailableQuestionsByStatus',
  schema: CountAvailableQuestionsByStatusInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const output = await d.countAvailableQuestionsByStatusUseCase.execute({
      userId,
      tagSlugs: input.tagSlugs,
      difficulties: input.difficulties,
    });

    return CountAvailableQuestionsByStatusOutputSchema.parse(output);
  },
});

export const getIncompletePracticeSession = createAction({
  action: 'getIncompletePracticeSession',
  schema: EmptyInputSchema,
  getDeps,
  execute: async (_input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);
    const output = await d.getIncompletePracticeSessionUseCase.execute({
      userId,
    });
    return GetIncompletePracticeSessionOutputSchema.parse(output);
  },
});

export const getCompletedSessionQuestionsWithFeedback = createAction({
  action: 'getCompletedSessionQuestionsWithFeedback',
  schema: GetCompletedSessionQuestionsWithFeedbackInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);
    return d.getCompletedSessionQuestionsWithFeedbackUseCase.execute({
      userId,
      sessionId: input.sessionId,
    });
  },
});

export const endPracticeSession = createAction({
  action: 'endPracticeSession',
  schema: EndPracticeSessionInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const { sessionId, idempotencyKey } = input;

    return executeIdempotent({
      d,
      userId,
      action: 'practice:endPracticeSession',
      idempotencyKey,
      outputSchema: EndPracticeSessionOutputSchema,
      beforeExecute: mutationBeforeExecute(
        'practice:endPracticeSession',
        userId,
        d,
      ),
      shouldCacheError: shouldCachePracticeSessionLifecycleError,
      execute: () =>
        d.endPracticeSessionUseCase.execute({
          userId,
          sessionId,
        }),
    });
  },
});

export const discardPracticeSession = createAction({
  action: 'discardPracticeSession',
  schema: DiscardPracticeSessionInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const { sessionId, idempotencyKey } = input;

    return executeIdempotent({
      d,
      userId,
      action: 'practice:discardPracticeSession',
      idempotencyKey,
      outputSchema: DiscardPracticeSessionOutputSchema,
      beforeExecute: mutationBeforeExecute(
        'practice:discardPracticeSession',
        userId,
        d,
      ),
      shouldCacheError: shouldCachePracticeSessionLifecycleError,
      execute: () =>
        d.discardPracticeSessionUseCase.execute({
          userId,
          sessionId,
        }),
    });
  },
});

export const finalizeExamAnswers = createAction({
  action: 'finalizeExamAnswers',
  schema: FinalizeExamAnswersInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const { sessionId, idempotencyKey, finalDraftAnswer, onlyIfExpired } =
      input;

    async function finalizeExam(): Promise<FinalizeExamAnswersOutput> {
      return FinalizeExamAnswersOutputSchema.parse(
        await d.finalizeExamAnswersUseCase.execute({
          userId,
          sessionId,
          ...(finalDraftAnswer ? { finalDraftAnswer } : {}),
          ...(onlyIfExpired !== undefined ? { onlyIfExpired } : {}),
        }),
      );
    }

    return executeIdempotent({
      d,
      userId,
      action: 'practice:finalizeExamAnswers',
      idempotencyKey,
      outputSchema: FinalizeExamAnswersOutputSchema,
      beforeExecute: mutationBeforeExecute(
        'practice:finalizeExamAnswers',
        userId,
        d,
      ),
      shouldCacheError: shouldCachePracticeSessionStateWriteError,
      execute: finalizeExam,
    });
  },
});

export const getPracticeSessionReview = createAction({
  action: 'getPracticeSessionReview',
  schema: GetPracticeSessionReviewInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);
    return d.getPracticeSessionReviewUseCase.execute({
      userId,
      sessionId: input.sessionId,
    });
  },
});

export const saveExamDraftAnswer = createAction({
  action: 'saveExamDraftAnswer',
  schema: SaveExamDraftAnswerInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    await enforceRateLimit({
      rateLimiter: d.rateLimiter,
      key: `practice:saveExamDraftAnswer:${userId}`,
      policy: EXAM_DRAFT_SAVE_RATE_LIMIT,
      message: (retryAfterSeconds) =>
        `Too many exam draft saves. Try again in ${retryAfterSeconds}s.`,
    });

    const output = await d.saveExamDraftAnswerUseCase.execute({
      userId,
      sessionId: input.sessionId,
      questionId: input.questionId,
      selectedChoiceId: input.selectedChoiceId,
      cumulativeMs: input.cumulativeMs,
    });

    return SaveExamDraftAnswerOutputSchema.parse(
      serializeSaveExamDraftAnswerOutput(output),
    );
  },
});

export const getPracticeSessionSummary = createAction({
  action: 'getPracticeSessionSummary',
  schema: GetPracticeSessionSummaryInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);
    return PracticeSessionSummaryOutputSchema.parse(
      await d.getPracticeSessionSummaryUseCase.execute({
        userId,
        sessionId: input.sessionId,
      }),
    );
  },
});

export const getPracticeSessionTiming = createAction({
  action: 'getPracticeSessionTiming',
  schema: GetPracticeSessionTimingInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);
    return PracticeSessionTimingOutputSchema.parse(
      await d.getPracticeSessionTimingUseCase.execute({
        userId,
        sessionId: input.sessionId,
      }),
    );
  },
});

export const getSessionHistory = createAction({
  action: 'getSessionHistory',
  schema: GetSessionHistoryInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);
    return d.getSessionHistoryUseCase.execute({
      userId,
      limit: input.limit,
      offset: input.offset,
      mode: input.mode ?? null,
    });
  },
});

export const setPracticeSessionQuestionMark = createAction({
  action: 'setPracticeSessionQuestionMark',
  schema: SetPracticeSessionQuestionMarkInputSchema,
  getDeps,
  execute: async (input, d, meta) => {
    const userId = await requireEntitledUserId(d, meta);

    const { sessionId, questionId, markedForReview, idempotencyKey } = input;
    const action = IdempotentActionNames.QuestionMark;

    return executeIdempotent({
      d,
      userId,
      action,
      idempotencyKey,
      outputSchema: SetPracticeSessionQuestionMarkOutputSchema,
      beforeExecute: mutationBeforeExecute(action, userId, d),
      shouldCacheError: shouldCacheQuestionMarkError,
      execute: () =>
        d.setPracticeSessionQuestionMarkUseCase.execute({
          userId,
          sessionId,
          questionId,
          markedForReview,
        }),
    });
  },
});
