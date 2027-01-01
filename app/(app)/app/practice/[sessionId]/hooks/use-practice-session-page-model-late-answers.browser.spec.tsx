import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import { createSummary } from './use-practice-session-exam-results-continuity.fixtures';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  errorResult,
  finalizeExamAnswersMock,
  getPracticeSessionSummaryMock,
  getSessionQuestionMock,
  mockActiveTimedExam,
  PracticeSessionPageModelViewProbe,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

/** Reaches the results while a request sent before zero has no answer yet. */
async function reachResultsDuring(action: 'save' | 'question' | 'mark') {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
  mockActiveTimedExam('2026-05-22T12:00:01.000Z', [
    BROWSER_QUESTION_1_ID,
    BROWSER_QUESTION_2_ID,
  ]);
  finalizeExamAnswersMock.mockResolvedValue(
    ok(createSummary({ sessionId: BROWSER_SESSION_ID })),
  );
  const save =
    createDeferred<Awaited<ReturnType<typeof saveExamDraftAnswerMock>>>();
  const question =
    createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
  const mark =
    createDeferred<
      Awaited<ReturnType<typeof setPracticeSessionQuestionMarkMock>>
    >();

  const screen = await render(<PracticeSessionPageModelViewProbe />);
  await screen.getByRole('radio', { name: 'Option A' }).click();
  if (action === 'save')
    saveExamDraftAnswerMock.mockReturnValueOnce(save.promise);
  if (action === 'question')
    getSessionQuestionMock.mockReturnValueOnce(question.promise);
  if (action === 'mark')
    setPracticeSessionQuestionMarkMock.mockReturnValueOnce(mark.promise);
  await screen
    .getByRole('button', {
      name: action === 'mark' ? 'Mark for review' : 'Next',
      exact: true,
    })
    .click();
  await vi.advanceTimersByTimeAsync(1_000);

  const results = screen.getByRole('heading', { name: 'Session Summary' });
  await expect.element(results).toBeVisible();
  return { screen, results, save, question, mark };
}

// The submission does not wait for the page's other requests (BUG-412), so they
// can be answered after it.
describe('an answer that comes after the results of an exam', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['save', 'question', 'mark'] as const)(
    'does not read the results again when it refuses a %s',
    async (action) => {
      const { screen, results, ...pending } = await reachResultsDuring(action);

      pending[action].resolve(
        errorResult('CONFLICT', 'Practice session already ended', {
          reason: 'practice_session_already_ended',
        }),
      );
      await vi.advanceTimersByTimeAsync(6_000);

      await expect.element(results).toBeVisible();
      await expect
        .element(screen.getByText('Practice session already ended'))
        .not.toBeInTheDocument();
      expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['save', 'mark'] as const)(
    'stays on the results when it confirms a %s',
    async (action) => {
      const { results, save, mark } = await reachResultsDuring(action);
      const questionReads = getSessionQuestionMock.mock.calls.length;

      const stored = ok({
        questionId: BROWSER_QUESTION_1_ID,
        markedForReview: action === 'mark',
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: null,
        draftSelectedChoiceId: BROWSER_CHOICE_1_ID,
        draftSavedAt: '2026-05-22T12:00:00.500Z',
        draftCumulativeMs: 500,
      });
      save.resolve(stored);
      mark.resolve(stored);
      await vi.advanceTimersByTimeAsync(6_000);

      await expect.element(results).toBeVisible();
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(questionReads);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );
});
