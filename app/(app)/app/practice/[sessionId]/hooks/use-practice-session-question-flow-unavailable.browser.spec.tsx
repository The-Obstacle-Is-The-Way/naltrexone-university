import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { SaveExamDraftAnswerOutput } from '@/src/adapters/controllers/practice-controller';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import type {
  SessionQuestionReply,
  UnavailableSessionQuestion,
} from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { sessionQuestionResult } from '../session-question-test-helpers';
import { usePracticeSessionQuestionFlow } from './use-practice-session-question-flow';

const fixtureSessionId = crypto.randomUUID();
const notFound = {
  ok: false as const,
  error: { code: 'NOT_FOUND' as const, message: 'Question not found' },
};
const choiceNotFound = {
  ok: false as const,
  error: { code: 'NOT_FOUND' as const, message: 'Choice not found' },
};
const fixtureQ1Id = crypto.randomUUID();
const fixtureChoiceId = crypto.randomUUID();

function withdrawnItem(questionId: string): UnavailableSessionQuestion {
  return {
    unavailable: true,
    availability: 'withdrawn',
    countsIfEndedNow: false,
    questionId,
    session: {
      sessionId: fixtureSessionId,
      mode: 'tutor',
      index: 0,
      total: 2,
      deadlineAt: null,
      remainingMs: null,
      isMarkedForReview: false,
    },
  };
}

function renderFlow(input: {
  getSessionQuestionFn: (
    request: unknown,
  ) => Promise<ActionResult<SessionQuestionReply>>;
  submitAnswerFn?: (
    request: unknown,
  ) => Promise<ActionResult<SubmitAnswerOutput>>;
}) {
  return renderHook(() =>
    usePracticeSessionQuestionFlow({
      sessionId: fixtureSessionId,
      isMounted: () => true,
      getSessionQuestionFn: input.getSessionQuestionFn,
      submitAnswerFn:
        input.submitAnswerFn ??
        vi.fn<
          (request: unknown) => Promise<ActionResult<SubmitAnswerOutput>>
        >(),
      saveExamDraftAnswerFn:
        vi.fn<
          (request: unknown) => Promise<ActionResult<SaveExamDraftAnswerOutput>>
        >(),
    }),
  );
}

// ADR-021 §3, ADR-022 Decision 5, Pattern Registry F-11: an item whose question
// became unavailable (here, withdrawn)
// after the session began has its place in the session and no question.
describe('usePracticeSessionQuestionFlow with an unavailable item (browser)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records an unavailable item and its state on load, with no question', async () => {
    const harness = await renderFlow({
      getSessionQuestionFn: vi.fn(async () =>
        sessionQuestionResult(withdrawnItem(fixtureQ1Id)),
      ),
    });

    await expect
      .poll(() => harness.result.current.unavailableItem)
      .toEqual({
        questionId: fixtureQ1Id,
        availability: 'withdrawn',
        countsIfEndedNow: false,
      });
    expect(harness.result.current.question).toBeNull();
    expect(harness.result.current.sessionInfo).toMatchObject({ index: 0 });
    expect(harness.result.current.loadState).toEqual({ status: 'ready' });
  });

  it('reloads the item, not an error, when a tutor answer finds its question withdrawn', async () => {
    const getSessionQuestionFn = vi
      .fn<(request: unknown) => Promise<ActionResult<SessionQuestionReply>>>()
      .mockResolvedValueOnce(
        sessionQuestionResult(
          createNextQuestion({
            questionId: fixtureQ1Id,
            choices: [
              { id: fixtureChoiceId, label: 'A', textMd: 'A', sortOrder: 1 },
            ],
            session: {
              sessionId: fixtureSessionId,
              mode: 'tutor',
              deadlineAt: null,
              remainingMs: null,
              index: 0,
              total: 2,
              isMarkedForReview: false,
            },
          }),
        ),
      )
      .mockResolvedValue(sessionQuestionResult(withdrawnItem(fixtureQ1Id)));
    const harness = await renderFlow({
      getSessionQuestionFn,
      submitAnswerFn: vi.fn(async () => notFound),
    });
    await expect
      .poll(() => harness.result.current.question?.questionId)
      .toBe(fixtureQ1Id);

    harness.result.current.onSelectChoice(fixtureChoiceId, 'pointer');

    await expect
      .poll(() => harness.result.current.unavailableItem)
      .toEqual({
        questionId: fixtureQ1Id,
        availability: 'withdrawn',
        countsIfEndedNow: false,
      });
    expect(getSessionQuestionFn).toHaveBeenLastCalledWith({
      sessionId: fixtureSessionId,
      questionId: fixtureQ1Id,
    });
    expect(harness.result.current.question).toBeNull();
    expect(harness.result.current.loadState).toEqual({ status: 'ready' });
  });

  it('keeps a not-found answer error when the item reloads still answerable', async () => {
    const question = createNextQuestion({
      questionId: fixtureQ1Id,
      choices: [{ id: fixtureChoiceId, label: 'A', textMd: 'A', sortOrder: 1 }],
      session: {
        sessionId: fixtureSessionId,
        mode: 'tutor',
        deadlineAt: null,
        remainingMs: null,
        index: 0,
        total: 2,
        isMarkedForReview: false,
      },
    });
    const harness = await renderFlow({
      getSessionQuestionFn: vi.fn(async () => sessionQuestionResult(question)),
      submitAnswerFn: vi.fn(async () => choiceNotFound),
    });
    await expect
      .poll(() => harness.result.current.question?.questionId)
      .toBe(fixtureQ1Id);

    harness.result.current.onSelectChoice(fixtureChoiceId, 'pointer');

    await expect
      .poll(() => harness.result.current.loadState)
      .toEqual({ status: 'error', message: 'Choice not found' });
    expect(harness.result.current.unavailableItem).toBeNull();
  });
});
