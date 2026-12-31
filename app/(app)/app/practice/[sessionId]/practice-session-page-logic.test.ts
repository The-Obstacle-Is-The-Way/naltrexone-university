import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequestSequencing } from '@/app/(app)/app/practice/shared/request-sequencing-test-helpers';
import { sessionQuestionResult } from './session-question-test-helpers';

const fixtureAttempt1Id = crypto.randomUUID();
const fixtureChoice1Id = crypto.randomUUID();
const fixtureQuestion1Id = crypto.randomUUID();
const fixtureQuestion2Id = crypto.randomUUID();
const fixtureQuestion9Id = crypto.randomUUID();
const fixtureSession1Id = crypto.randomUUID();

const { captureExceptionMock } = vi.hoisted(() => ({
  captureExceptionMock: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({
  captureException: captureExceptionMock,
}));

import {
  createLoadNextQuestionAction,
  loadNextQuestion,
  submitAnswerForQuestion,
} from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import type { SessionQuestionReply } from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

function createFixtureNextQuestion(
  overrides: Parameters<typeof createNextQuestion>[0] = {},
) {
  return createNextQuestion({
    questionId: fixtureQuestion1Id,
    session: {
      sessionId: fixtureSession1Id,
      mode: 'tutor',
      index: 0,
      total: 1,
      deadlineAt: null,
      remainingMs: null,
      isMarkedForReview: false,
    },
    choices: [
      {
        id: fixtureChoice1Id,
        label: 'A',
        textMd: 'Choice A',
        sortOrder: 1,
      },
    ],
    ...overrides,
  });
}

describe('practice-session-page-logic', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    captureExceptionMock.mockReset();
  });

  describe('loadNextQuestion', () => {
    it('ignores stale responses when a newer request finishes first', async () => {
      const first = createDeferred<ActionResult<SessionQuestionReply>>();
      const second = createDeferred<ActionResult<SessionQuestionReply>>();
      let latestRequestId = 0;
      const responseQueue = [first.promise, second.promise];

      const getSessionQuestionFn = vi.fn(async () => {
        const nextResponse = responseQueue.shift();
        if (!nextResponse) {
          throw new Error('Unexpected call to getSessionQuestionFn');
        }
        return nextResponse;
      });

      const setQuestion = vi.fn();
      const setSessionInfo = vi.fn();
      const setLoadState = vi.fn();

      const createRequestSequenceId = () => {
        latestRequestId += 1;
        return latestRequestId;
      };
      const isLatestRequest = (requestId: number) =>
        requestId === latestRequestId;

      const loadFirst = loadNextQuestion({
        sessionId: fixtureSession1Id,
        getSessionQuestionFn,
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion,
        setSessionInfo,
        setUnavailableItem: vi.fn(),
        createRequestSequenceId,
        isLatestRequest,
      });

      const loadSecond = loadNextQuestion({
        sessionId: fixtureSession1Id,
        getSessionQuestionFn,
        nowMs: () => 5678,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion,
        setSessionInfo,
        setUnavailableItem: vi.fn(),
        createRequestSequenceId,
        isLatestRequest,
      });

      second.resolve(
        sessionQuestionResult(
          createFixtureNextQuestion({
            questionId: fixtureQuestion2Id,
            slug: 'q-2',
            session: {
              sessionId: fixtureSession1Id,
              mode: 'tutor',

              deadlineAt: null,

              remainingMs: null,

              index: 1,
              total: 2,
            },
          }),
        ),
      );
      await loadSecond;

      first.resolve(
        sessionQuestionResult(
          createFixtureNextQuestion({
            session: {
              sessionId: fixtureSession1Id,
              mode: 'tutor',

              deadlineAt: null,

              remainingMs: null,

              index: 0,
              total: 2,
            },
          }),
        ),
      );
      await loadFirst;

      expect(setQuestion).toHaveBeenCalledTimes(1);
      expect(setQuestion).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: fixtureQuestion2Id }),
      );
      expect(setSessionInfo.mock.calls.at(-1)?.[0]).toEqual(
        expect.objectContaining({ index: 1 }),
      );
      expect(setLoadState.mock.calls.at(-1)?.[0]).toEqual({ status: 'ready' });
    });

    it('loads the next question and updates sessionInfo when present', async () => {
      const setLoadState = vi.fn();
      const setSelectedChoiceId = vi.fn();
      const setSubmitResult = vi.fn();
      const setSubmitRequestToken = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setQuestion = vi.fn();
      const setSessionInfo = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () =>
          sessionQuestionResult(
            createFixtureNextQuestion({
              session: {
                sessionId: fixtureSession1Id,
                mode: 'tutor',

                deadlineAt: null,

                remainingMs: null,

                index: 0,
                total: 2,
              },
            }),
          ),
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId,
        setSubmitResult,
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        setSessionInfo,
        setUnavailableItem: vi.fn(),
      });

      expect(setQuestion).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: fixtureQuestion1Id }),
      );
      expect(setQuestionLoadedAt).toHaveBeenCalledWith(1234);
      expect(setSubmitRequestToken).toHaveBeenLastCalledWith(null);
      expect(setSessionInfo).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'tutor', index: 0 }),
      );
      expect(setLoadState).toHaveBeenCalledWith({ status: 'ready' });
    });

    it('forwards questionId when loading a specific session question', async () => {
      const getSessionQuestionFn = vi.fn(async () =>
        sessionQuestionResult(createFixtureNextQuestion()),
      );

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        questionId: fixtureQuestion9Id,
        getSessionQuestionFn,
        nowMs: () => 1234,
        setLoadState: vi.fn(),
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion: vi.fn(),
        setSessionInfo: vi.fn(),
        setUnavailableItem: vi.fn(),
      });

      expect(getSessionQuestionFn).toHaveBeenCalledWith({
        sessionId: fixtureSession1Id,
        questionId: fixtureQuestion9Id,
      });
    });

    it('forwards fromIndex when advancing sequentially', async () => {
      const getSessionQuestionFn = vi.fn(async () =>
        sessionQuestionResult(createFixtureNextQuestion()),
      );

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        fromIndex: 4,
        getSessionQuestionFn,
        nowMs: () => 1234,
        setLoadState: vi.fn(),
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion: vi.fn(),
        setSessionInfo: vi.fn(),
        setUnavailableItem: vi.fn(),
      });

      expect(getSessionQuestionFn).toHaveBeenCalledWith({
        sessionId: fixtureSession1Id,
        fromIndex: 4,
      });
    });

    it('preserves sessionInfo when no next question is returned', async () => {
      const setSubmitRequestToken = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setQuestion = vi.fn();
      const setSessionInfo = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () =>
          ok({ stage: 'all-answered' as const, mode: 'tutor' as const }),
        nowMs: () => 1234,
        setLoadState: vi.fn(),
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        setSessionInfo,
        setUnavailableItem: vi.fn(),
      });

      expect(setQuestion).toHaveBeenCalledWith(null);
      expect(setQuestionLoadedAt).toHaveBeenLastCalledWith(null);
      expect(setSubmitRequestToken).toHaveBeenLastCalledWith(null);
      expect(setSessionInfo).not.toHaveBeenCalled();
    });

    it('sets error state when controller fails', async () => {
      const setLoadState = vi.fn();
      const setQuestion = vi.fn();
      const setSubmitRequestToken = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () => err('INTERNAL_ERROR', 'Boom'),
        nowMs: () => 0,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken,
        setQuestionLoadedAt: vi.fn(),
        setQuestion,
        setSessionInfo: vi.fn(),
        setUnavailableItem: vi.fn(),
      });

      expect(setQuestion).toHaveBeenCalledWith(null);
      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Boom',
      });
      expect(setSubmitRequestToken).toHaveBeenLastCalledWith(null);
    });

    it('sets error state when controller throws', async () => {
      const setLoadState = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setSubmitRequestToken = vi.fn();
      const setQuestion = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () => {
          throw new Error('Boom');
        },
        nowMs: () => 0,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        setSessionInfo: vi.fn(),
        setUnavailableItem: vi.fn(),
      });

      expect(setQuestion).toHaveBeenCalledWith(null);
      expect(setQuestionLoadedAt).toHaveBeenLastCalledWith(null);
      expect(setSubmitRequestToken).toHaveBeenLastCalledWith(null);
      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Boom',
      });
    });

    it('returns no state updates when unmounted during loadNextQuestion', async () => {
      const deferred = createDeferred<ActionResult<SessionQuestionReply>>();
      let mounted = true;

      const setLoadState = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setSubmitRequestToken = vi.fn();
      const setQuestion = vi.fn();
      const setSessionInfo = vi.fn();

      const promise = loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () => deferred.promise,
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        setSessionInfo,
        setUnavailableItem: vi.fn(),
        isMounted: () => mounted,
      });

      mounted = false;
      deferred.resolve(sessionQuestionResult(createFixtureNextQuestion()));
      await promise;

      expect(setQuestion).not.toHaveBeenCalled();
      expect(setQuestionLoadedAt).not.toHaveBeenCalledWith(1234);
      expect(setSubmitRequestToken).toHaveBeenCalledTimes(1);
      expect(setSessionInfo).not.toHaveBeenCalled();
      expect(setLoadState).not.toHaveBeenCalledWith({ status: 'ready' });
    });
  });

  describe('createLoadNextQuestionAction', () => {
    it('runs load inside startTransition', () => {
      const startTransition = vi.fn((fn: () => void) => fn());
      const setLoadState = vi.fn();

      const action = createLoadNextQuestionAction({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        startTransition,
        getSessionQuestionFn: async () =>
          sessionQuestionResult(createFixtureNextQuestion()),
        nowMs: () => 0,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion: vi.fn(),
        setSessionInfo: vi.fn(),
        setUnavailableItem: vi.fn(),
      });

      action();

      expect(startTransition).toHaveBeenCalledTimes(1);
      expect(setLoadState).toHaveBeenCalledWith({ status: 'loading' });
    });
  });

  describe('submitAnswerForQuestion', () => {
    it('submits the answer with the sessionId and sets result on success', async () => {
      const submitAnswerFn = vi.fn(async () =>
        ok({
          attemptId: fixtureAttempt1Id,
          isCorrect: true,
          correctChoiceId: fixtureChoice1Id,
          explanationMd: 'Because...',
          referenceMd: null,
          choiceExplanations: [],
        } satisfies SubmitAnswerOutput),
      );
      const setLoadState = vi.fn();
      const setSubmitResult = vi.fn();

      await submitAnswerForQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        question: createFixtureNextQuestion(),
        selectedChoiceId: fixtureChoice1Id,
        questionLoadedAtMs: 1000,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn,
        nowMs: () => 5000,
        setLoadState,
        setSubmitResult,
      });

      expect(submitAnswerFn).toHaveBeenCalledWith({
        questionId: fixtureQuestion1Id,
        choiceId: fixtureChoice1Id,
        sessionId: fixtureSession1Id,
        idempotencyKey: 'idem_1',
        timeSpentSeconds: 4,
      });
      expect(setSubmitResult).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: true }),
        fixtureQuestion1Id,
      );
      expect(setLoadState).toHaveBeenCalledWith({ status: 'ready' });
    });

    it('does nothing when question is null', async () => {
      const submitAnswerFn = vi.fn(async () =>
        ok({
          attemptId: fixtureAttempt1Id,
          isCorrect: true,
          correctChoiceId: fixtureChoice1Id,
          explanationMd: 'Because...',
          referenceMd: null,
          choiceExplanations: [],
        } satisfies SubmitAnswerOutput),
      );

      const setLoadState = vi.fn();
      const setSubmitResult = vi.fn();

      await submitAnswerForQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        question: null,
        selectedChoiceId: fixtureChoice1Id,
        questionLoadedAtMs: 0,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn,
        nowMs: () => 0,
        setLoadState,
        setSubmitResult,
      });

      expect(submitAnswerFn).not.toHaveBeenCalled();
      expect(setLoadState).not.toHaveBeenCalled();
      expect(setSubmitResult).not.toHaveBeenCalled();
    });

    it('does nothing when selectedChoiceId is null', async () => {
      const submitAnswerFn = vi.fn(async () =>
        ok({
          attemptId: fixtureAttempt1Id,
          isCorrect: true,
          correctChoiceId: fixtureChoice1Id,
          explanationMd: 'Because...',
          referenceMd: null,
          choiceExplanations: [],
        } satisfies SubmitAnswerOutput),
      );

      const setLoadState = vi.fn();
      const setSubmitResult = vi.fn();

      await submitAnswerForQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        question: createFixtureNextQuestion(),
        selectedChoiceId: null,
        questionLoadedAtMs: 0,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn,
        nowMs: () => 0,
        setLoadState,
        setSubmitResult,
      });

      expect(submitAnswerFn).not.toHaveBeenCalled();
      expect(setLoadState).not.toHaveBeenCalled();
      expect(setSubmitResult).not.toHaveBeenCalled();
    });

    it('sets error state when submit fails', async () => {
      const setLoadState = vi.fn();

      await submitAnswerForQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        question: createFixtureNextQuestion(),
        selectedChoiceId: fixtureChoice1Id,
        questionLoadedAtMs: 0,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn: async () => err('INTERNAL_ERROR', 'Boom'),
        nowMs: () => 0,
        setLoadState,
        setSubmitResult: vi.fn(),
      });

      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Boom',
      });
    });

    it('sets error state when submit throws', async () => {
      const setLoadState = vi.fn();

      await submitAnswerForQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        question: createFixtureNextQuestion(),
        selectedChoiceId: fixtureChoice1Id,
        questionLoadedAtMs: 0,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn: async () => {
          throw new Error('Boom');
        },
        nowMs: () => 0,
        setLoadState,
        setSubmitResult: vi.fn(),
      });

      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Boom',
      });
    });

    it('returns no state updates when unmounted during submitAnswerForQuestion', async () => {
      const deferred = createDeferred<ActionResult<SubmitAnswerOutput>>();
      let mounted = true;

      const setLoadState = vi.fn();
      const setSubmitResult = vi.fn();

      const promise = submitAnswerForQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        question: createFixtureNextQuestion(),
        selectedChoiceId: fixtureChoice1Id,
        questionLoadedAtMs: 0,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn: async () => deferred.promise,
        nowMs: () => 0,
        setLoadState,
        setSubmitResult,
        isMounted: () => mounted,
      });

      mounted = false;
      deferred.resolve(
        ok({
          attemptId: fixtureAttempt1Id,
          isCorrect: true,
          correctChoiceId: fixtureChoice1Id,
          explanationMd: 'Because...',
          referenceMd: null,
          choiceExplanations: [],
        } satisfies SubmitAnswerOutput),
      );
      await promise;

      expect(setSubmitResult).not.toHaveBeenCalled();
      expect(setLoadState).not.toHaveBeenCalledWith({ status: 'ready' });
    });

    it('returns no state updates when submit response is stale', async () => {
      const deferred = createDeferred<ActionResult<SubmitAnswerOutput>>();
      const setLoadState = vi.fn();
      const setSubmitResult = vi.fn();
      const onSuccess = vi.fn();

      const promise = submitAnswerForQuestion({
        sessionId: fixtureSession1Id,
        question: createFixtureNextQuestion(),
        selectedChoiceId: fixtureChoice1Id,
        questionLoadedAtMs: 0,
        submitRequestToken: null,
        createIdempotencyKey: () => 'idem_1',
        setSubmitRequestToken: vi.fn(),
        submitAnswerFn: async () => deferred.promise,
        nowMs: () => 0,
        setLoadState,
        setSubmitResult,
        onSuccess,
        createRequestSequenceId: () => 1,
        isLatestRequest: () => false,
      });

      deferred.resolve(
        ok({
          attemptId: fixtureAttempt1Id,
          isCorrect: true,
          correctChoiceId: fixtureChoice1Id,
          explanationMd: 'Because...',
          referenceMd: null,
          choiceExplanations: [],
        } satisfies SubmitAnswerOutput),
      );
      await promise;

      expect(setSubmitResult).not.toHaveBeenCalled();
      expect(setLoadState).not.toHaveBeenCalled();
      expect(onSuccess).not.toHaveBeenCalled();
    });
  });
});
