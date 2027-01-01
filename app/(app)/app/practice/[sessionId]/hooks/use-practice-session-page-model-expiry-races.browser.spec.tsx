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
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getPracticeSessionTimingMock,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  mockCompletedTutorSession,
  PracticeSessionPageModelViewProbe,
  renderExamPageModel,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

// A faked clock runs on while a click waits, so leave time for the clicks.
function startExam(total: 1 | 2 = 2) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
  getSessionQuestionMock.mockResolvedValueOnce(timedQuestion(0, total));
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
        deadlineAt: '2026-05-22T12:00:05.000Z',
        remainingMs: index === 0 ? 5_000 : 4_750,
        index,
        total,
        isMarkedForReview: false,
      },
    }),
  );
}

async function finishQuestionsAtZero(read: 'stage' | 'review') {
  startExam();
  getPracticeSessionReviewMock.mockResolvedValueOnce(
    errorResult('INTERNAL_ERROR', 'Navigator unavailable'),
  );

  const screen = await render(<PracticeSessionPageModelViewProbe />);
  await expect.element(screen.getByText('Navigator unavailable')).toBeVisible();
  await screen.getByRole('radio', { name: 'Option A' }).click();

  const stage =
    createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
  const review =
    createDeferred<Awaited<ReturnType<typeof getPracticeSessionReviewMock>>>();
  if (read === 'stage')
    getSessionQuestionMock.mockReturnValueOnce(stage.promise);
  else {
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'exam' }),
    );
    getPracticeSessionReviewMock.mockReturnValueOnce(review.promise);
  }
  await screen.getByRole('button', { name: 'Next', exact: true }).click();
  expect(getSessionQuestionMock).toHaveBeenLastCalledWith({
    sessionId: BROWSER_SESSION_ID,
    fromIndex: 0,
  });
  expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(
    read === 'stage' ? 1 : 2,
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  return { screen, stage, review };
}

function twoQuestionSummary(answered: 1 | 2) {
  return ok(
    createSummary({
      sessionId: BROWSER_SESSION_ID,
      questionCount: 2,
      endedAt: '2026-05-22T12:00:05.000Z',
      totals: {
        answered,
        scored: 2,
        correct: 1,
        accuracy: 0.5,
        durationSeconds: 144,
      },
    }),
  );
}

function answeredReview(endedAt: string | null) {
  return ok({
    ...createReviewResponse({
      mode: 'exam',
      totalCount: 2,
      answeredCount: 2,
      markedCount: 0,
      rows: [BROWSER_QUESTION_1_ID, BROWSER_QUESTION_2_ID].map(
        (questionId, index) =>
          createReviewRow({
            questionId,
            order: index + 1,
            isAnswered: true,
            isCorrect: endedAt ? index === 0 : null,
          }),
      ),
    }),
    ...(endedAt ? { endedAt } : {}),
  });
}

describe('exam expiry during navigation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops the old countdown while another session is loading', async () => {
    startExam(1);
    const page = await renderExamPageModel();
    const next = mockCompletedTutorSession();
    const pending =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockReturnValueOnce(pending.promise);
    await page.rerender({ sessionId: next.sessionId });
    expect(getPracticeSessionSummaryMock).toHaveBeenLastCalledWith({
      sessionId: next.sessionId,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    pending.resolve(ok(next));
    await expect.poll(() => page.result.current.summary).toEqual(next);
  });

  it.each(['draft save', 'mark', 'submission', 'expiry'] as const)(
    'retries only results after %s reports that another tab submitted',
    {
      meta: {
        ruleProof: {
          file: 'app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-expiry-races.browser.spec.tsx',
          title:
            'retries only results after %s reports that another tab submitted',
        },
      },
    },
    async (action) => {
      startExam(1);
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await screen.getByRole('radio', { name: 'Option A' }).click();
      const ended = errorResult('CONFLICT', 'Practice session already ended', {
        reason: 'practice_session_already_ended',
      });
      finalizeExamAnswersMock.mockResolvedValue(ended);
      getPracticeSessionSummaryMock.mockResolvedValue(
        errorResult('INTERNAL_ERROR', 'Results unavailable'),
      );
      getPracticeSessionTimingMock.mockResolvedValue(
        ok({ deadlineAt: '2026-05-22T12:00:05.000Z', remainingMs: 0 }),
      );
      if (action === 'draft save') {
        getPracticeSessionSummaryMock.mockRejectedValueOnce(
          new Error('Could not load your results.'),
        );
        saveExamDraftAnswerMock.mockResolvedValueOnce(ended);
        await screen.getByRole('button', { name: 'Review & Submit' }).click();
      } else if (action === 'mark') {
        setPracticeSessionQuestionMarkMock.mockResolvedValueOnce(ended);
        await screen.getByRole('button', { name: 'Mark for review' }).click();
      } else if (action === 'submission') {
        mockBookmarksAndReview(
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
        );
        await screen.getByRole('button', { name: 'Review & Submit' }).click();
        await screen.getByRole('button', { name: 'Submit exam' }).click();
        await screen.getByRole('button', { name: 'Confirm submit' }).click();
      }
      await vi.advanceTimersByTimeAsync(12_000);
      const expectedSubmissions =
        action === 'expiry' || action === 'submission' ? 1 : 0;
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(
        expectedSubmissions,
      );
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
      await expect
        .element(
          screen.getByText(
            action === 'draft save'
              ? 'Could not load your results.'
              : 'Results unavailable',
          ),
        )
        .toBeVisible();
      await expect
        .element(screen.getByRole('heading', { name: 'Practice Session' }))
        .toBeVisible();
      for (const name of [
        'Submit exam',
        'End session',
        'Review & Submit',
        /Open question 1/,
      ]) {
        await expect
          .element(screen.getByRole('button', { name }))
          .not.toBeInTheDocument();
      }
      await expect
        .element(screen.getByRole('radio', { name: 'Option A' }))
        .not.toBeInTheDocument();
      getPracticeSessionSummaryMock.mockResolvedValueOnce(
        ok(
          createSummary({
            sessionId: BROWSER_SESSION_ID,
            endedAt: '2026-05-22T12:00:05.000Z',
            questionCount: 1,
            totals: {
              answered: 1,
              scored: 1,
              correct: 1,
              accuracy: 1,
              durationSeconds: 1,
            },
          }),
        ),
      );
      await screen.getByRole('button', { name: 'Try again' }).click();
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
      expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(
        action === 'draft save' || action === 'submission' ? 1 : 0,
      );
      expect(setPracticeSessionQuestionMarkMock).toHaveBeenCalledTimes(
        action === 'mark' ? 1 : 0,
      );
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(
        expectedSubmissions,
      );
    },
  );

  it.each(['save', 'question', 'expired question', 'mark', 'review'] as const)(
    'honors completion from a late %s even if the queued expiry fails',
    async (action) => {
      startExam(action === 'review' ? 1 : 2);
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await screen.getByRole('radio', { name: 'Option A' }).click();
      const ended = errorResult('CONFLICT', 'Practice session already ended', {
        reason: 'practice_session_already_ended',
      });
      const late = createDeferred<typeof ended>();
      const expiredQuestion =
        createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
      const review =
        createDeferred<
          Awaited<ReturnType<typeof getPracticeSessionReviewMock>>
        >();
      const expiry =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      finalizeExamAnswersMock.mockReturnValueOnce(expiry.promise);
      if (action === 'review')
        getPracticeSessionReviewMock.mockReturnValueOnce(review.promise);
      if (action === 'save')
        saveExamDraftAnswerMock.mockReturnValueOnce(late.promise);
      if (action === 'question')
        getSessionQuestionMock.mockReturnValueOnce(late.promise);
      if (action === 'expired question')
        getSessionQuestionMock.mockReturnValueOnce(expiredQuestion.promise);
      if (action === 'mark')
        setPracticeSessionQuestionMarkMock.mockReturnValueOnce(late.promise);
      await screen
        .getByRole('button', {
          name: {
            mark: 'Mark for review',
            save: 'Next',
            question: 'Next',
            'expired question': 'Next',
            review: 'Review & Submit',
          }[action],
          exact: true,
        })
        .click();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      getPracticeSessionSummaryMock.mockResolvedValueOnce(
        errorResult('INTERNAL_ERROR', 'Results unavailable'),
      );
      if (action === 'review') {
        review.resolve(
          ok({
            ...createReviewResponse({
              mode: 'exam',
              totalCount: 1,
              answeredCount: 1,
              markedCount: 0,
              rows: [
                createReviewRow({
                  questionId: BROWSER_QUESTION_1_ID,
                  order: 1,
                  isAnswered: true,
                  isCorrect: true,
                }),
              ],
            }),
            endedAt: '2026-05-22T12:00:05.000Z',
          }),
        );
      } else if (action === 'expired question') {
        expect(getSessionQuestionMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ questionId: BROWSER_QUESTION_2_ID }),
        );
        expiredQuestion.resolve(ok({ stage: 'over', mode: 'exam' }));
      } else {
        late.resolve(ended);
      }
      await vi.advanceTimersByTimeAsync(50);
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
      expiry.resolve(errorResult('INTERNAL_ERROR', 'Late submission failed'));
      await vi.advanceTimersByTimeAsync(7_000);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      await expect
        .element(screen.getByText('Results unavailable'))
        .toBeVisible();
      await expect
        .element(screen.getByRole('button', { name: 'Try again' }))
        .toBeEnabled();
    },
  );

  it('retries results if completion overtakes the first question before mode is known', async () => {
    startExam(1);
    getSessionQuestionMock.mockReset().mockResolvedValue(
      errorResult('CONFLICT', 'Practice session already ended', {
        reason: 'practice_session_already_ended',
      }),
    );
    getPracticeSessionSummaryMock.mockRejectedValueOnce(
      new Error('Results unavailable'),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .element(screen.getByText('Practice session already ended'))
      .toBeVisible();
    getPracticeSessionSummaryMock.mockResolvedValueOnce(
      ok(createSummary({ sessionId: BROWSER_SESSION_ID })),
    );
    await screen.getByRole('button', { name: 'Try again' }).click();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
  });

  it.each([
    'active review',
    'failed review',
    'rejected review',
    'active stage',
  ] as const)(
    'keeps retrying expiry if a late %s follows the last unanswered question',
    async (outcome) => {
      const read = outcome === 'active stage' ? 'stage' : 'review';
      const { screen, stage, review } = await finishQuestionsAtZero(read);
      switch (outcome) {
        case 'active stage':
          stage.resolve(ok({ stage: 'all-answered', mode: 'exam' }));
          break;
        case 'rejected review':
          review.reject(new Error('Review failed'));
          break;
        case 'failed review':
          review.resolve(errorResult('INTERNAL_ERROR', 'Review failed'));
          break;
        case 'active review':
          review.resolve(answeredReview(null));
          break;
      }
      await vi.advanceTimersByTimeAsync(6_000);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
      expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(
        read === 'stage' ? 1 : 2,
      );
      await expect
        .element(screen.getByRole('heading', { name: 'Review & Submit' }))
        .not.toBeInTheDocument();
    },
  );

  it.each(['stage', 'review'] as const)(
    'accepts completion if a late %s follows the last unanswered question',
    async (read) => {
      const { screen, stage, review } = await finishQuestionsAtZero(read);
      const completed = twoQuestionSummary(2);
      getPracticeSessionSummaryMock.mockResolvedValueOnce(completed);
      if (read === 'stage') stage.resolve(ok({ stage: 'over', mode: 'exam' }));
      else review.resolve(answeredReview(completed.data.endedAt));
      await vi.advanceTimersByTimeAsync(6_000);
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps retrying expiry when a failed Next is retried across zero', async () => {
    startExam();
    getSessionQuestionMock.mockRejectedValueOnce(new Error('Next unavailable'));
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.element(screen.getByText('Next unavailable')).toBeVisible();
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(1);

    // Delay the retry across zero.
    const retry = createDeferred<never>();
    getSessionQuestionMock.mockReturnValueOnce(retry.promise);
    const expiry =
      createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
    finalizeExamAnswersMock.mockReturnValueOnce(expiry.promise);
    await screen.getByRole('button', { name: 'Try again' }).click();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    retry.reject(new Error('Offline'));
    await vi.advanceTimersByTimeAsync(0);
    expiry.resolve(errorResult('INTERNAL_ERROR', 'Finalize failed'));
    finalizeExamAnswersMock.mockResolvedValueOnce(twoQuestionSummary(1));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(3);
  });

  it('keeps a late question locked at zero after a failed expiry and a failed timing check', async () => {
    startExam();
    const next =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
    getSessionQuestionMock.mockReturnValueOnce(next.promise);
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await vi.advanceTimersByTimeAsync(250);
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await vi.advanceTimersByTimeAsync(4_750);
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(2);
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
      await vi.advanceTimersByTimeAsync(4_750);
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
    await vi.advanceTimersByTimeAsync(5_250);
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
      [{ finalDraftAnswer: { cumulativeMs: 5_000 } }],
      [{ finalDraftAnswer: { cumulativeMs: 5_000 } }],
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
      await vi.advanceTimersByTimeAsync(5_000);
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
      await vi.advanceTimersByTimeAsync(5_000);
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
      expect(sent.cumulativeMs).toBeLessThan(5_000);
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
      await vi.advanceTimersByTimeAsync(5_000);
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
        cumulativeMs: 5_000,
      };
      expect(finalizeExamAnswersMock.mock.calls).toMatchObject([
        [{ finalDraftAnswer: atZero }],
        [{ finalDraftAnswer: atZero }],
      ]);
    },
  );

  it('retries a failed stage when returning to an exam after a failed expiry', async () => {
    startExam();
    const page = await renderExamPageModel();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'tutor' }),
    );
    await page.rerender({ sessionId: crypto.randomUUID() });
    await expect.poll(() => page.result.current.sessionMode).toBe('tutor');

    getSessionQuestionMock.mockRejectedValueOnce(new Error('Offline'));
    await page.rerender({ sessionId: BROWSER_SESSION_ID });
    await vi.advanceTimersByTimeAsync(0);
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(3);
    expect(page.result.current.loadState).toEqual({
      status: 'error',
      message: 'Offline',
    });

    const summary = twoQuestionSummary(2);
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'over', mode: 'exam' }),
    );
    getPracticeSessionSummaryMock.mockResolvedValueOnce(summary);
    getPracticeSessionReviewMock.mockResolvedValueOnce(
      answeredReview(summary.data.endedAt),
    );
    page.result.current.onTryAgain();
    await expect.poll(() => page.result.current.summary).toEqual(summary.data);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  });
});
