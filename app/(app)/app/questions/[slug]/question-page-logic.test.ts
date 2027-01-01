import { afterEach, describe, expect, it, vi } from 'vitest';

const fixtureAttempt1Id2 = crypto.randomUUID();
const fixtureQuestion1Id = crypto.randomUUID();
const fixtureSession1Id2 = crypto.randomUUID();

const { captureExceptionMock } = vi.hoisted(() => ({
  captureExceptionMock: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({
  captureException: captureExceptionMock,
}));

import {
  createLoadQuestionAction,
  loadQuestion,
  normalizeReviewIdentifiers,
  sessionNavigationQuestions,
} from '@/app/(app)/app/questions/[slug]/question-page-logic';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { err, ok } from '@/src/adapters/controllers/action-result';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import { createQuestion } from '@/src/domain/test-helpers';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

function createQuestionOutput(): GetQuestionBySlugOutput {
  const question = createQuestion({
    id: fixtureQuestion1Id,
    slug: 'q-1',
    stemMd: '#',
    difficulty: 'easy',
    choices: [],
  });

  return {
    questionId: question.id,
    slug: question.slug,
    stemMd: question.stemMd,
    difficulty: question.difficulty,
    availability: 'available',
    superseded: false,
    answerKeyChanged: false,
    review: null,
    choices: question.choices.map((c) => ({
      id: c.id,
      label: c.label,
      textMd: c.textMd,
    })),
  };
}

describe('question-page-logic', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    captureExceptionMock.mockReset();
  });

  describe('normalizeReviewIdentifiers', () => {
    it('keeps attemptId when sessionId is absent', () => {
      expect(
        normalizeReviewIdentifiers({
          mode: 'review',
          attemptId: fixtureAttempt1Id2,
        }),
      ).toEqual({
        attemptId: fixtureAttempt1Id2,
        sessionId: undefined,
        normalized: false,
      });
    });

    it('prefers sessionId when both attemptId and sessionId are provided in review mode', () => {
      expect(
        normalizeReviewIdentifiers({
          mode: 'review',
          sessionId: fixtureSession1Id2,
          attemptId: fixtureAttempt1Id2,
        }),
      ).toEqual({
        attemptId: undefined,
        sessionId: fixtureSession1Id2,
        normalized: true,
      });
    });

    // BUG-394: an edited address can carry an empty ID, which names nothing.
    it.each([
      {
        given: 'an empty session beside an attempt',
        ids: { sessionId: '', attemptId: fixtureAttempt1Id2 },
        named: { sessionId: undefined, attemptId: fixtureAttempt1Id2 },
      },
      {
        given: 'an empty attempt beside a session',
        ids: { sessionId: fixtureSession1Id2, attemptId: '' },
        named: { sessionId: fixtureSession1Id2, attemptId: undefined },
      },
      {
        given: 'an empty session alone',
        ids: { sessionId: '' },
        named: { sessionId: undefined, attemptId: undefined },
      },
      {
        given: 'an empty attempt alone',
        ids: { attemptId: '' },
        named: { sessionId: undefined, attemptId: undefined },
      },
      {
        given: 'two empty IDs',
        ids: { sessionId: '', attemptId: '' },
        named: { sessionId: undefined, attemptId: undefined },
      },
    ])('treats an empty ID as absent, given $given', ({ ids, named }) => {
      expect(normalizeReviewIdentifiers({ mode: 'review', ...ids })).toEqual({
        ...named,
        normalized: false,
      });
    });
  });

  describe('loadQuestion', () => {
    it.each([
      [undefined, { slug: 'q-1' }],
      [
        { attemptId: 'attempt-1' },
        { slug: 'q-1', review: { attemptId: 'attempt-1' } },
      ],
      [{}, { slug: 'q-1', review: {} }],
    ])(
      'asks for the reviewed answer’s revision when reviewing (%j)',
      async (review, expectedRequest) => {
        const requests: unknown[] = [];

        await loadQuestion({
          slug: 'q-1',
          review,
          getQuestionBySlugFn: async (request) => {
            requests.push(request);
            return ok(createQuestionOutput());
          },
          nowMs: () => 1234,
          setLoadState: () => undefined,
          setSelectedChoiceId: () => undefined,
          setSubmitResult: () => undefined,
          setSubmitRequestToken: () => undefined,
          setQuestionLoadedAt: () => undefined,
          setQuestion: () => undefined,
        });

        expect(requests).toEqual([expectedRequest]);
      },
    );

    it('loads question and resets state on success', async () => {
      const setLoadState = vi.fn();
      const setSelectedChoiceId = vi.fn();
      const setSubmitResult = vi.fn();
      const setSubmitRequestToken = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setQuestion = vi.fn();

      await loadQuestion({
        slug: 'q-1',
        getQuestionBySlugFn: async () => ok(createQuestionOutput()),
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId,
        setSubmitResult,
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
      });

      expect(setLoadState).toHaveBeenCalledWith({ status: 'loading' });
      expect(setSelectedChoiceId).toHaveBeenCalledWith(null);
      expect(setSubmitResult).toHaveBeenCalledWith(null);
      expect(setSubmitRequestToken).toHaveBeenCalledWith(null);
      expect(setQuestionLoadedAt).toHaveBeenCalledWith(null);

      expect(setQuestion).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: fixtureQuestion1Id }),
      );
      expect(setQuestionLoadedAt).toHaveBeenCalledWith(1234);
      expect(setSubmitRequestToken).toHaveBeenLastCalledWith(null);
      expect(setLoadState).toHaveBeenCalledWith({ status: 'ready' });
    });

    it('sets error state and clears question on failure', async () => {
      const setLoadState = vi.fn();
      const setSelectedChoiceId = vi.fn();
      const setSubmitResult = vi.fn();
      const setSubmitRequestToken = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setQuestion = vi.fn();

      await loadQuestion({
        slug: 'q-1',
        getQuestionBySlugFn: async () => err('NOT_FOUND', 'Question not found'),
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId,
        setSubmitResult,
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
      });

      expect(setQuestion).toHaveBeenCalledWith(null);
      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Question not found',
      });
    });

    it('uses the standard read timeout tier when loading a question', async () => {
      vi.useFakeTimers();
      try {
        const setLoadState = vi.fn();
        const setSelectedChoiceId = vi.fn();
        const setSubmitResult = vi.fn();
        const setSubmitRequestToken = vi.fn();
        const setQuestionLoadedAt = vi.fn();
        const setQuestion = vi.fn();

        const promise = loadQuestion({
          slug: 'q-1',
          getQuestionBySlugFn: async () => new Promise<never>(() => {}),
          nowMs: () => 1234,
          setLoadState,
          setSelectedChoiceId,
          setSubmitResult,
          setSubmitRequestToken,
          setQuestionLoadedAt,
          setQuestion,
        });

        await vi.advanceTimersByTimeAsync(10_000);
        await promise;

        expect(setQuestion).toHaveBeenCalledWith(null);
        expect(setLoadState).toHaveBeenCalledWith({
          status: 'error',
          message: 'Request timed out. Please try again.',
        });
        expect(captureExceptionMock).toHaveBeenCalledWith(expect.any(Error), {
          tags: {
            component: 'QuestionPageLogic',
            action: 'loadQuestion',
          },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns no state updates when unmounted during loadQuestion', async () => {
      const deferred = createDeferred<ActionResult<GetQuestionBySlugOutput>>();
      let mounted = true;

      const setLoadState = vi.fn();
      const setSelectedChoiceId = vi.fn();
      const setSubmitResult = vi.fn();
      const setSubmitRequestToken = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setQuestion = vi.fn();

      const promise = loadQuestion({
        slug: 'q-1',
        getQuestionBySlugFn: async () => deferred.promise,
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId,
        setSubmitResult,
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        isMounted: () => mounted,
      });

      mounted = false;
      deferred.resolve(ok(createQuestionOutput()));
      await promise;

      expect(setQuestion).not.toHaveBeenCalled();
      expect(setQuestionLoadedAt).not.toHaveBeenCalledWith(1234);
      expect(setSubmitRequestToken).toHaveBeenCalledTimes(1);
      expect(setLoadState).not.toHaveBeenCalledWith({ status: 'ready' });
    });

    it('ignores stale response when isStale callback returns true', async () => {
      const deferred = createDeferred<ActionResult<GetQuestionBySlugOutput>>();
      let stale = false;

      const setLoadState = vi.fn();
      const setQuestion = vi.fn();
      const setQuestionLoadedAt = vi.fn();
      const setSubmitRequestToken = vi.fn();

      const promise = loadQuestion({
        slug: 'q-1',
        getQuestionBySlugFn: async () => deferred.promise,
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        isMounted: () => true,
        isStale: () => stale,
      });

      stale = true;
      deferred.resolve(ok(createQuestionOutput()));
      await promise;

      expect(setQuestion).not.toHaveBeenCalled();
      expect(setQuestionLoadedAt).not.toHaveBeenCalledWith(1234);
      expect(setSubmitRequestToken).toHaveBeenCalledTimes(1);
      expect(setLoadState).not.toHaveBeenCalledWith({ status: 'ready' });
    });

    it('returns error state when controller throws', async () => {
      const setLoadState = vi.fn();
      const setQuestion = vi.fn();
      const error = new Error('Boom');

      await expect(
        loadQuestion({
          slug: 'q-1',
          getQuestionBySlugFn: async () => {
            throw error;
          },
          nowMs: () => 1234,
          setLoadState,
          setSelectedChoiceId: vi.fn(),
          setSubmitResult: vi.fn(),
          setSubmitRequestToken: vi.fn(),
          setQuestionLoadedAt: vi.fn(),
          setQuestion,
        }),
      ).resolves.toBeUndefined();

      expect(setQuestion).toHaveBeenCalledWith(null);
      expect(setLoadState).toHaveBeenCalledWith({
        status: 'error',
        message: 'Boom',
      });
      expect(captureExceptionMock).toHaveBeenCalledWith(error, {
        tags: {
          component: 'QuestionPageLogic',
          action: 'loadQuestion',
        },
      });
    });
  });

  describe('createLoadQuestionAction', () => {
    it('runs load inside startTransition', async () => {
      const startTransition = vi.fn((fn: () => void) => fn());
      const setLoadState = vi.fn();

      const action = createLoadQuestionAction({
        slug: 'q-1',
        startTransition,
        getQuestionBySlugFn: async () => ok(createQuestionOutput()),
        nowMs: () => 1234,
        setLoadState,
        setSelectedChoiceId: vi.fn(),
        setSubmitResult: vi.fn(),
        setSubmitRequestToken: vi.fn(),
        setQuestionLoadedAt: vi.fn(),
        setQuestion: vi.fn(),
      });

      action();

      expect(startTransition).toHaveBeenCalledTimes(1);
      expect(setLoadState).toHaveBeenCalledWith({ status: 'loading' });
    });
  });
});

// DEBT-498: the question page's session navigator names a result no score
// counts, as the other navigators do.
describe('sessionNavigationQuestions', () => {
  const row = {
    isAvailable: true as const,
    availability: 'available' as const,
    questionId: crypto.randomUUID(),
    slug: 'q-1',
    stemMd: 'Stem',
    difficulty: 'easy' as const,
    order: 1,
    isAnswered: true,
    isCorrect: true,
    isOmitted: false,
    markedForReview: false,
    answerKeyChanged: false,
  };

  it('keeps available rows, in order, marking those no score counts', () => {
    expect(
      sessionNavigationQuestions([
        row,
        {
          isAvailable: false,
          availability: null,
          questionId: crypto.randomUUID(),
          order: 2,
          isAnswered: false,
          isCorrect: null,
          isOmitted: false,
          markedForReview: false,
          answerKeyChanged: false,
        },
        { ...row, slug: 'q-3', order: 3, availability: 'withdrawn' },
        { ...row, slug: 'q-4', order: 4, answerKeyChanged: true },
      ]),
    ).toEqual([
      {
        slug: 'q-1',
        order: 1,
        isCorrect: true,
        notScored: false,
        wasRetried: false,
      },
      {
        slug: 'q-3',
        order: 3,
        isCorrect: true,
        notScored: true,
        wasRetried: false,
      },
      {
        slug: 'q-4',
        order: 4,
        isCorrect: true,
        notScored: true,
        wasRetried: false,
      },
    ]);
  });
});
