import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import {
  createPostExamReview,
  createPostExamReviewRow,
  createSummary,
} from './use-practice-session-exam-results-continuity.fixtures';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  errorResult,
  finalizeExamAnswersMock,
  getCompletedSessionQuestionsWithFeedbackMock,
  getNextQuestionMock,
  getPracticeSessionReviewMock,
  getPracticeSessionTimingMock,
  mockBookmarksAndReview,
  PracticeSessionPageModelViewProbe,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

function startExam(total: 1 | 2 = 2) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
  getNextQuestionMock.mockResolvedValueOnce(timedQuestion(0, total));
  mockBookmarksAndReview(
    createReviewResponse({
      mode: 'exam',
      totalCount: total,
      answeredCount: 0,
      markedCount: 0,
      rows: [BROWSER_QUESTION_1_ID, BROWSER_QUESTION_2_ID]
        .slice(0, total)
        .map((questionId, index) =>
          createReviewRow({ questionId, order: index + 1 }),
        ),
    }),
  );
  finalizeExamAnswersMock.mockResolvedValue(
    errorResult('INTERNAL_ERROR', 'Finalize failed'),
  );
}

function timedQuestion(index: 0 | 1, total = 2) {
  return ok(
    createQuestionResponse({
      questionId: index === 0 ? BROWSER_QUESTION_1_ID : BROWSER_QUESTION_2_ID,
      choices: [CHOICE_1, CHOICE_2],
      session: {
        mode: 'exam',
        deadlineAt: '2026-05-22T12:00:01.000Z',
        remainingMs: index === 0 ? 1_000 : 750,
        index,
        total,
        isMarkedForReview: false,
      },
    }),
  );
}

describe('exam expiry during navigation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a late question locked at zero after a failed expiry and a failed timing check', async () => {
    startExam();
    const next =
      createDeferred<Awaited<ReturnType<typeof getNextQuestionMock>>>();
    getNextQuestionMock.mockReturnValueOnce(next.promise);
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await vi.advanceTimersByTimeAsync(250);
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await vi.advanceTimersByTimeAsync(750);
    expect(getNextQuestionMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    const readsAtZero = getPracticeSessionTimingMock.mock.calls.length;
    next.resolve(timedQuestion(1));
    await vi.advanceTimersByTimeAsync(0);
    await expect
      .element(screen.getByTestId('question-id'))
      .toHaveTextContent(BROWSER_QUESTION_1_ID);
    const choice = screen.getByRole('radio', { name: 'Option B' });
    await vi.advanceTimersByTimeAsync(100);
    await expect.element(choice).toBeDisabled();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(readsAtZero);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock.mock.calls[1]?.[0]).toMatchObject({
      finalDraftAnswer: { questionId: BROWSER_QUESTION_1_ID },
    });
  });

  it.each(['succeeds', 'fails'])(
    'keeps the deadline retry active when review %s after zero',
    async (outcome) => {
      startExam(1);
      const review =
        createDeferred<
          Awaited<ReturnType<typeof getPracticeSessionReviewMock>>
        >();
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await screen.getByRole('radio', { name: 'Option A' }).click();
      await vi.advanceTimersByTimeAsync(250);
      getPracticeSessionReviewMock.mockReturnValueOnce(review.promise);
      await screen
        .getByRole('button', { name: 'Review & Submit', exact: true })
        .click();
      await expect.element(screen.getByText('Loading review...')).toBeVisible();
      await vi.advanceTimersByTimeAsync(750);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      if (outcome === 'fails') review.reject(new Error('Review unavailable'));
      else
        review.resolve(
          ok(
            createReviewResponse({
              mode: 'exam',
              totalCount: 1,
              answeredCount: 1,
              markedCount: 0,
              rows: [
                createReviewRow({
                  questionId: BROWSER_QUESTION_1_ID,
                  order: 1,
                  isAnswered: true,
                }),
              ],
            }),
          ),
        );
      await vi.advanceTimersByTimeAsync(0);
      await expect
        .element(screen.getByRole('alert'))
        .toMatchTextContent('Finalize failed');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
    },
  );

  it('ignores the second expiry signal when a mark comes back after zero', async () => {
    startExam(1);
    const mark =
      createDeferred<
        Awaited<ReturnType<typeof setPracticeSessionQuestionMarkMock>>
      >();
    setPracticeSessionQuestionMarkMock.mockReturnValueOnce(mark.promise);
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.getByRole('button', { name: 'Mark for review' }).click();
    await vi.advanceTimersByTimeAsync(1_250);
    expect(setPracticeSessionQuestionMarkMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    mark.resolve(
      errorResult('CONFLICT', 'Exam time has expired', {
        reason: 'exam_time_expired',
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(finalizeExamAnswersMock.mock.calls).toMatchObject([
      [{ finalDraftAnswer: { cumulativeMs: 1_000 } }],
      [{ finalDraftAnswer: { cumulativeMs: 1_000 } }],
    ]);
  });

  it.each(['succeeds', 'fails'])(
    'waits for a confirmed fallback submission that %s across zero',
    async (outcome) => {
      startExam(1);
      const manual =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      finalizeExamAnswersMock.mockReturnValueOnce(manual.promise);
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await screen.getByRole('radio', { name: 'Option A' }).click();
      getPracticeSessionReviewMock.mockRejectedValueOnce(
        new Error('Review unavailable'),
      );
      await screen.getByRole('button', { name: 'Review & Submit' }).click();
      await screen.getByRole('button', { name: 'Submit exam' }).click();
      await screen.getByRole('button', { name: 'Confirm submit' }).click();
      await expect
        .poll(() => finalizeExamAnswersMock.mock.calls.length)
        .toBe(1);
      expect(finalizeExamAnswersMock.mock.calls[0]?.[0]).not.toHaveProperty(
        'onlyIfExpired',
      );
      await vi.advanceTimersByTimeAsync(1_000);
      const submissionsAtZero = finalizeExamAnswersMock.mock.calls.length;
      if (outcome === 'succeeds') {
        getCompletedSessionQuestionsWithFeedbackMock.mockResolvedValueOnce(
          ok({
            ...createPostExamReview(
              createPostExamReviewRow({
                questionId: BROWSER_QUESTION_1_ID,
                order: 1,
              }),
            ),
            sessionId: BROWSER_SESSION_ID,
          }),
        );
        manual.resolve(
          ok(
            createSummary({
              sessionId: BROWSER_SESSION_ID,
              questionCount: 1,
              totals: {
                answered: 1,
                scored: 1,
                correct: 1,
                accuracy: 1,
                durationSeconds: 72,
              },
            }),
          ),
        );
      } else {
        manual.resolve(
          errorResult('INTERNAL_ERROR', 'Manual submission failed'),
        );
      }
      await vi.advanceTimersByTimeAsync(6_000);
      expect(submissionsAtZero).toBe(1);
      if (outcome === 'succeeds') {
        expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
        expect(
          getCompletedSessionQuestionsWithFeedbackMock,
        ).toHaveBeenCalledTimes(1);
      } else {
        expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
        expect(finalizeExamAnswersMock.mock.calls[1]?.[0]).toMatchObject({
          onlyIfExpired: true,
        });
      }
    },
  );

  it.each(['Next', 'Review & Submit'])(
    'joins a server expiry from %s when the browser reaches zero later',
    async (button) => {
      startExam(button === 'Next' ? 2 : 1);
      const expiry =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      const save =
        createDeferred<Awaited<ReturnType<typeof saveExamDraftAnswerMock>>>();
      saveExamDraftAnswerMock.mockReturnValueOnce(save.promise);
      finalizeExamAnswersMock.mockReturnValueOnce(expiry.promise);
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await screen.getByRole('radio', { name: 'Option A' }).click();
      await vi.advanceTimersByTimeAsync(250);
      await screen.getByRole('button', { name: button, exact: true }).click();
      await vi.advanceTimersByTimeAsync(150);
      const readsBeforeRefusal = getPracticeSessionTimingMock.mock.calls.length;
      save.resolve(
        errorResult('CONFLICT', 'Exam time has expired', {
          reason: 'exam_time_expired',
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      await expect
        .poll(() => finalizeExamAnswersMock.mock.calls.length)
        .toBe(1);
      const readsBeforeSubmission =
        getPracticeSessionTimingMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1_000);
      const submissionsBeforeResponse =
        finalizeExamAnswersMock.mock.calls.length;
      expiry.resolve(errorResult('INTERNAL_ERROR', 'Finalize failed'));
      await vi.advanceTimersByTimeAsync(6_000);
      expect(submissionsBeforeResponse).toBe(1);
      expect(readsBeforeSubmission).toBe(readsBeforeRefusal);
      // Browser interaction can advance fake time. Compare both submissions
      // to the actual draft sent before the delayed refusal.
      const sent = saveExamDraftAnswerMock.mock.calls[0]?.[0];
      if (!sent || typeof sent !== 'object' || !('cumulativeMs' in sent))
        throw new Error('Missing draft time');
      expect(sent.cumulativeMs).toBeGreaterThan(0);
      expect(sent.cumulativeMs).toBeLessThan(1_000);
      const atCutoff = {
        questionId: BROWSER_QUESTION_1_ID,
        selectedChoiceId: BROWSER_CHOICE_1_ID,
        cumulativeMs: sent.cumulativeMs,
      };
      expect(finalizeExamAnswersMock.mock.calls).toMatchObject([
        [{ onlyIfExpired: true, finalDraftAnswer: atCutoff }],
        [{ onlyIfExpired: true, finalDraftAnswer: atCutoff }],
      ]);
    },
  );

  it.each(['Next', 'Review & Submit'])(
    'keeps a late %s save refusal from duplicating an in-flight expiry',
    async (button) => {
      startExam(button === 'Next' ? 2 : 1);
      const save =
        createDeferred<Awaited<ReturnType<typeof saveExamDraftAnswerMock>>>();
      const expiry =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      saveExamDraftAnswerMock.mockReturnValueOnce(save.promise);
      finalizeExamAnswersMock.mockReturnValueOnce(expiry.promise);
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await screen.getByRole('radio', { name: 'Option A' }).click();
      await vi.advanceTimersByTimeAsync(250);
      await screen.getByRole('button', { name: button, exact: true }).click();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(1);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      save.resolve(
        errorResult('CONFLICT', 'Exam time has expired', {
          reason: 'exam_time_expired',
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      const submissionsBeforeResponse =
        finalizeExamAnswersMock.mock.calls.length;
      expiry.resolve(errorResult('INTERNAL_ERROR', 'Finalize failed'));
      await vi.advanceTimersByTimeAsync(6_000);
      expect(submissionsBeforeResponse).toBe(1);
      const atZero = {
        questionId: BROWSER_QUESTION_1_ID,
        selectedChoiceId: BROWSER_CHOICE_1_ID,
        cumulativeMs: 1_000,
      };
      expect(finalizeExamAnswersMock.mock.calls).toMatchObject([
        [{ finalDraftAnswer: atZero }],
        [{ finalDraftAnswer: atZero }],
      ]);
    },
  );
});
