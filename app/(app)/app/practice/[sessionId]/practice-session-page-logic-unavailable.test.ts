import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadNextQuestion,
  submitAnswerForQuestion,
} from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import { createRequestSequencing } from '@/app/(app)/app/practice/shared/request-sequencing-test-helpers';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { sessionQuestionResult } from './session-question-test-helpers';

const fixtureChoice1Id = crypto.randomUUID();
const fixtureQuestion1Id = crypto.randomUUID();
const fixtureQuestion2Id = crypto.randomUUID();
const fixtureSession1Id = crypto.randomUUID();

function createFixtureNextQuestion() {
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
      { id: fixtureChoice1Id, label: 'A', textMd: 'Choice A', sortOrder: 1 },
    ],
  });
}

afterEach(() => {
  vi.useRealTimers();
});

// ADR-021 §3, ADR-022 Decision 5 and Pattern Registry F-11: a session item
// whose question became unavailable after the session began.
describe('practice-session-page-logic, unavailable session items', () => {
  describe('loadNextQuestion', () => {
    // A question held after the session began comes back as its state and
    // its place in the session, with no content.
    it('records an unavailable item and its state, with no question, and moves the session to it', async () => {
      const setLoadState = vi.fn();
      const setQuestion = vi.fn();
      const setSessionInfo = vi.fn();
      const setUnavailableItem = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () =>
          sessionQuestionResult({
            unavailable: true as const,
            availability: 'under_review' as const,
            countsIfEndedNow: false,
            questionId: fixtureQuestion2Id,
            session: {
              sessionId: fixtureSession1Id,
              mode: 'exam' as const,
              index: 1,
              total: 2,
              deadlineAt: null,
              remainingMs: null,
              isMarkedForReview: false,
            },
          }),
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion,
        setSessionInfo,
        setUnavailableItem,
      });

      expect(setUnavailableItem).toHaveBeenLastCalledWith({
        questionId: fixtureQuestion2Id,
        availability: 'under_review',
        countsIfEndedNow: false,
      });
      expect(setQuestion).toHaveBeenLastCalledWith(null);
      expect(setSessionInfo).toHaveBeenLastCalledWith(
        expect.objectContaining({ mode: 'exam', index: 1, total: 2 }),
      );
      expect(setLoadState).toHaveBeenLastCalledWith({ status: 'ready' });
    });

    // A tutor answer already given on a question retired since still counts,
    // and the page carries that through to the notice.
    it('records whether the unavailable item would still count', async () => {
      const setUnavailableItem = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () =>
          sessionQuestionResult({
            unavailable: true as const,
            availability: 'retired' as const,
            countsIfEndedNow: true,
            questionId: fixtureQuestion2Id,
            session: {
              sessionId: fixtureSession1Id,
              mode: 'tutor' as const,
              index: 1,
              total: 2,
              deadlineAt: null,
              remainingMs: null,
              isMarkedForReview: false,
            },
          }),
        nowMs: () => 1234,
        setLoadState: vi.fn(),
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion: vi.fn(),
        setSessionInfo: vi.fn(),
        setUnavailableItem,
      });

      expect(setUnavailableItem).toHaveBeenLastCalledWith({
        questionId: fixtureQuestion2Id,
        availability: 'retired',
        countsIfEndedNow: true,
      });
    });

    it('clears a recorded unavailable item when a question loads', async () => {
      const setQuestion = vi.fn();
      const setUnavailableItem = vi.fn();

      await loadNextQuestion({
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: async () =>
          sessionQuestionResult(createFixtureNextQuestion()),
        nowMs: () => 1234,
        setLoadState: vi.fn(),
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion,
        setSessionInfo: vi.fn(),
        setUnavailableItem,
      });

      expect(setUnavailableItem).toHaveBeenLastCalledWith(null);
      expect(setQuestion).toHaveBeenLastCalledWith(
        expect.objectContaining({ questionId: fixtureQuestion1Id }),
      );
    });
  });

  // ADR-021 §3: the question became unavailable while the learner had it
  // open. A not-found answer asks for the item: if it comes back unavailable,
  // the page
  // loads it and the notice replaces the error; otherwise the error stands.
  const withdrawnItem = {
    unavailable: true as const,
    availability: 'withdrawn' as const,
    countsIfEndedNow: false,
    questionId: fixtureQuestion1Id,
    session: {
      sessionId: fixtureSession1Id,
      mode: 'tutor' as const,
      index: 0,
      total: 1,
      deadlineAt: null,
      remainingMs: null,
      isMarkedForReview: false,
    },
  };

  function reloadWith(
    getSessionQuestionFn: Parameters<
      typeof loadNextQuestion
    >[0]['getSessionQuestionFn'],
  ) {
    const setUnavailableItem = vi.fn();
    return {
      setUnavailableItem,
      reload: {
        ...createRequestSequencing(),
        sessionId: fixtureSession1Id,
        getSessionQuestionFn: vi.fn(getSessionQuestionFn),
        recoverSession: vi.fn(async () => true),
        nowMs: () => 0,
        setLoadState: vi.fn(),
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion: vi.fn(),
        setSessionInfo: vi.fn(),
        setUnavailableItem,
      },
    };
  }

  function submitNotFound(
    reload: ReturnType<typeof reloadWith>['reload'],
    setLoadState: (state: unknown) => void,
    message = 'Question not found',
  ) {
    return submitAnswerForQuestion({
      createRequestSequenceId: reload.createRequestSequenceId,
      isLatestRequest: reload.isLatestRequest,
      sessionId: fixtureSession1Id,
      question: createFixtureNextQuestion(),
      selectedChoiceId: fixtureChoice1Id,
      questionLoadedAtMs: 0,
      submitRequestToken: null,
      createIdempotencyKey: () => 'idem_1',
      setSubmitRequestToken: vi.fn(),
      submitAnswerFn: async () => err('NOT_FOUND', message),
      nowMs: () => 0,
      setLoadState,
      setSubmitResult: vi.fn(),
      reload,
    });
  }

  describe('submitAnswerForQuestion', () => {
    it('loads the item, with no error, when it comes back unavailable', async () => {
      const setLoadState = vi.fn();
      const { reload, setUnavailableItem } = reloadWith(async () =>
        sessionQuestionResult(withdrawnItem),
      );

      await submitNotFound(reload, setLoadState);

      expect(reload.getSessionQuestionFn).toHaveBeenCalledTimes(1);
      expect(reload.getSessionQuestionFn).toHaveBeenCalledWith({
        sessionId: fixtureSession1Id,
        questionId: fixtureQuestion1Id,
      });
      expect(setUnavailableItem).toHaveBeenLastCalledWith({
        questionId: fixtureQuestion1Id,
        availability: 'withdrawn',
        countsIfEndedNow: false,
      });
      expect(setLoadState).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'error' }),
      );
    });

    it('follows the result of a single item read if another tab ended the session', async () => {
      const setLoadState = vi.fn();
      const { reload } = reloadWith(async () =>
        ok({ stage: 'over' as const, mode: 'tutor' as const }),
      );
      await submitNotFound(reload, setLoadState);
      expect(reload.recoverSession).toHaveBeenCalledWith({
        reason: 'over',
        mode: 'tutor',
        canCommit: expect.any(Function),
      });
      expect(reload.getSessionQuestionFn).toHaveBeenCalledTimes(1);
      expect(setLoadState).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'error' }),
      );
    });
    it('ignores an item read overtaken by navigation after a not-found answer', async () => {
      const pending =
        createDeferred<ReturnType<typeof sessionQuestionResult>>();
      const started = createDeferred<void>();
      const { reload, setUnavailableItem } = reloadWith(async () => {
        started.resolve();
        return pending.promise;
      });
      const setLoadState = vi.fn();
      const submit = submitNotFound(reload, setLoadState);
      await started.promise;
      reload.createRequestSequenceId();
      pending.resolve(sessionQuestionResult(withdrawnItem));
      await submit;
      expect(setUnavailableItem).not.toHaveBeenCalled();
      expect(reload.setLoadState).not.toHaveBeenCalled();
      expect(setLoadState).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'error' }),
      );
    });
    it('keeps the error, loading nothing, when the item is still answerable', async () => {
      const setLoadState = vi.fn();
      const { reload, setUnavailableItem } = reloadWith(async () =>
        sessionQuestionResult(createFixtureNextQuestion()),
      );

      await submitNotFound(reload, setLoadState, 'Choice not found');

      expect(reload.getSessionQuestionFn).toHaveBeenCalledTimes(1);
      expect(setUnavailableItem).not.toHaveBeenCalled();
      expect(setLoadState).toHaveBeenLastCalledWith({
        status: 'error',
        message: 'Choice not found',
      });
    });

    it('keeps the error when asking for the item fails', async () => {
      const setLoadState = vi.fn();
      const { reload } = reloadWith(async () => {
        throw new Error('offline');
      });

      await submitNotFound(reload, setLoadState);

      expect(setLoadState).toHaveBeenLastCalledWith({
        status: 'error',
        message: 'Question not found',
      });
    });

    it('keeps the error when asking for the item gets no reply', async () => {
      vi.useFakeTimers();
      const setLoadState = vi.fn();
      const { reload } = reloadWith(() => new Promise(() => undefined));

      const submit = submitNotFound(reload, setLoadState);
      await vi.advanceTimersByTimeAsync(STANDARD_READ_TIMEOUT_MS);
      await submit;

      expect(setLoadState).toHaveBeenLastCalledWith({
        status: 'error',
        message: 'Question not found',
      });
    });

    it('asks for nothing after a submit error other than not-found', async () => {
      const setLoadState = vi.fn();
      const { reload } = reloadWith(async () =>
        sessionQuestionResult(withdrawnItem),
      );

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
        reload,
      });

      expect(reload.getSessionQuestionFn).not.toHaveBeenCalled();
      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Boom',
      });
    });
  });
});
