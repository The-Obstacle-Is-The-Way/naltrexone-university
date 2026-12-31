import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import {
  ApplicationConflictReasons,
  PracticeSessionConflictMessages,
  UserConflictMessages,
} from '@/src/application/errors';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';

import {
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import {
  BROWSER_QUESTION_1_ID,
  BROWSER_SESSION_ID,
  endPracticeSessionMock,
  errorResult,
  getNextQuestionMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  mockCompletedTutorSession,
  mockExamReviewNavigationSession,
  PracticeSessionPageModelHookProbe,
  PracticeSessionPageModelNavigationProbe,
  PracticeSessionPageModelSummaryProbe,
  renderExamPageModel,
  renderSessionPageModel,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

describe('usePracticeSessionPageModel (browser)', () => {
  it('opens an ended tutor session into summary after the server confirms completion', async () => {
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'over', mode: 'tutor' }),
    );
    getNextQuestionMock.mockImplementation(async () => {
      throw new Error('getNextQuestion should not be called');
    });
    getPracticeSessionSummaryMock.mockResolvedValue(
      ok({
        sessionId: BROWSER_SESSION_ID,
        endedAt: '2026-02-07T00:20:00.000Z',
        mode: 'tutor',
        questionCount: 2,
        totals: {
          answered: 1,
          scored: 2,
          correct: 1,
          accuracy: 0.5,
          durationSeconds: 1200,
        },
      }),
    );
    getPracticeSessionReviewMock.mockResolvedValue(
      ok(
        createReviewResponse({
          mode: 'tutor',
          totalCount: 2,
          answeredCount: 1,
          markedCount: 0,
          rows: [
            createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
          ],
        }),
      ),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-mode'))
      .toMatchTextContent('tutor');
    await expect
      .element(screen.getByTestId('summary-session-id'))
      .toMatchTextContent(BROWSER_SESSION_ID);
    expect(getNextQuestionMock).not.toHaveBeenCalled();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
  });

  it('opens an ended exam session into summary after the server confirms completion', async () => {
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'over', mode: 'exam' }),
    );
    getNextQuestionMock.mockImplementation(async () => {
      throw new Error('getNextQuestion should not be called');
    });
    getPracticeSessionSummaryMock.mockResolvedValue(
      ok({
        sessionId: BROWSER_SESSION_ID,
        endedAt: '2026-02-07T00:20:00.000Z',
        mode: 'exam',
        questionCount: 2,
        totals: {
          answered: 2,
          scored: 2,
          correct: 0,
          accuracy: 0,
          durationSeconds: 1200,
        },
      }),
    );
    getPracticeSessionReviewMock.mockResolvedValue(
      ok(
        createReviewResponse({
          mode: 'exam',
          totalCount: 2,
          answeredCount: 2,
          markedCount: 0,
          rows: [
            createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
          ],
        }),
      ),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-mode'))
      .toMatchTextContent('exam');
    expect(getNextQuestionMock).not.toHaveBeenCalled();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
  });

  it('opens an active session with one stage read and no summary refusal', async () => {
    const stage =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
    getSessionQuestionMock.mockReturnValue(stage.promise);
    getPracticeSessionSummaryMock.mockImplementation(async () => {
      throw new Error('Unexpected summary probe');
    });
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'tutor',
        totalCount: 2,
        answeredCount: 0,
        markedCount: 0,
      }),
    );
    const screen = await render(<PracticeSessionPageModelSummaryProbe />);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
    expect(getNextQuestionMock).not.toHaveBeenCalled();
    await expect
      .poll(() => getSessionQuestionMock.mock.calls)
      .toEqual([[{ sessionId: BROWSER_SESSION_ID }]]);
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent(/^$/);
    stage.resolve(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'tutor',
            deadlineAt: null,
            remainingMs: null,
            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it('shows the server error without reloading when the stage read reports an email-ownership conflict', async () => {
    getSessionQuestionMock.mockResolvedValue(
      errorResult(
        'CONFLICT',
        UserConflictMessages.EmailOwnedByAnotherIdentity,
        {
          reason: ApplicationConflictReasons.UserEmailOwnedByAnotherIdentity,
        },
      ),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent(UserConflictMessages.EmailOwnedByAnotherIdentity);
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it('shows the summary when resuming an exam that expires during getSessionQuestion', async () => {
    getPracticeSessionSummaryMock.mockResolvedValueOnce(
      ok({
        sessionId: BROWSER_SESSION_ID,
        endedAt: '2026-02-07T00:20:00.000Z',
        mode: 'exam',
        questionCount: 2,
        totals: {
          answered: 2,
          scored: 2,
          correct: 1,
          accuracy: 0.5,
          durationSeconds: 1200,
        },
      }),
    );
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'over', mode: 'exam' }),
    );
    getPracticeSessionReviewMock.mockResolvedValue(
      ok(
        createReviewResponse({
          mode: 'exam',
          totalCount: 2,
          answeredCount: 2,
          markedCount: 0,
          rows: [
            createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
          ],
        }),
      ),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(1);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-mode'))
      .toMatchTextContent('exam');
    await expect
      .element(screen.getByTestId('summary-session-id'))
      .toMatchTextContent(BROWSER_SESSION_ID);
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(/^$/);
  });

  it('does not commit expired-exam recovery results after unmount', async () => {
    const recoverySummary =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();

    getPracticeSessionSummaryMock.mockImplementationOnce(
      () => recoverySummary.promise,
    );
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'over', mode: 'exam' }),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(1);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('summary-session-id'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('summary-mode'))
      .toMatchTextContent(/^$/);

    await screen.unmount();
    recoverySummary.resolve(
      ok({
        sessionId: BROWSER_SESSION_ID,
        endedAt: '2026-02-07T00:20:00.000Z',
        mode: 'exam',
        questionCount: 2,
        totals: {
          answered: 2,
          scored: 2,
          correct: 1,
          accuracy: 0.5,
          durationSeconds: 1200,
        },
      }),
    );
    await expect
      .poll(() => document.querySelector('[data-testid="active-view"]'))
      .toBeNull();
    await expect
      .poll(() => document.querySelector('[data-testid="summary-session-id"]'))
      .toBeNull();
    await expect
      .poll(() => document.querySelector('[data-testid="summary-mode"]'))
      .toBeNull();
    await expect
      .poll(() => document.body.textContent ?? '')
      .not.toContain(BROWSER_SESSION_ID);
  });

  it('does not read the summary when Next reports all tutor questions answered', async () => {
    getSessionQuestionMock
      .mockResolvedValueOnce(
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_1_ID,
            session: {
              mode: 'tutor',
              deadlineAt: null,
              remainingMs: null,
              index: 0,
              total: 1,
              isMarkedForReview: false,
            },
          }),
        ),
      )
      .mockResolvedValueOnce(ok({ stage: 'all-answered', mode: 'tutor' }));
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'tutor',
        totalCount: 1,
        answeredCount: 0,
        markedCount: 0,
        rows: [
          createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
        ],
      }),
    );

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);

    await screen.getByRole('button', { name: 'next-question' }).click();

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(/^$/);
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it('recovers a summary when ending a tutor session reports AlreadyEnded', async () => {
    getPracticeSessionSummaryMock.mockResolvedValueOnce(
      ok({
        sessionId: BROWSER_SESSION_ID,
        endedAt: '2026-02-07T00:20:00.000Z',
        mode: 'tutor',
        questionCount: 2,
        totals: {
          answered: 1,
          scored: 2,
          correct: 1,
          accuracy: 0.5,
          durationSeconds: 1200,
        },
      }),
    );
    getSessionQuestionMock.mockResolvedValue(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'tutor',

            deadlineAt: null,

            remainingMs: null,

            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    getPracticeSessionReviewMock.mockResolvedValue(
      ok(
        createReviewResponse({
          mode: 'tutor',
          totalCount: 2,
          answeredCount: 1,
          markedCount: 0,
          rows: [
            createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
          ],
        }),
      ),
    );
    endPracticeSessionMock.mockResolvedValue(
      errorResult('CONFLICT', PracticeSessionConflictMessages.AlreadyEnded, {
        reason: ApplicationConflictReasons.AlreadyEnded,
      }),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');

    await screen.getByRole('button', { name: 'end-session' }).click();

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-session-id'))
      .toMatchTextContent(BROWSER_SESSION_ID);
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent(/^$/);
  });

  it('waits for a new stage on retry after an initial read failure', async () => {
    const deferredStage =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();

    getSessionQuestionMock
      .mockResolvedValueOnce(
        errorResult('INTERNAL_ERROR', 'Initial read failed'),
      )
      .mockImplementationOnce(() => deferredStage.promise);
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'tutor',
        totalCount: 2,
        answeredCount: 0,
        markedCount: 0,
      }),
    );

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent('Initial read failed');
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getNextQuestionMock).not.toHaveBeenCalled();

    await screen.getByRole('button', { name: 'try-again' }).click();

    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    await expect.poll(() => getNextQuestionMock.mock.calls.length).toBe(0);
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('loading');

    deferredStage.resolve(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'tutor',

            deadlineAt: null,

            remainingMs: null,

            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      ),
    );

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it('sets error state and enables retry when the initial stage read times out', async () => {
    vi.useFakeTimers();
    try {
      const deferredStage = createDeferred<ActionResult<never>>();

      getSessionQuestionMock
        .mockImplementationOnce(() => deferredStage.promise)
        .mockResolvedValueOnce(
          ok(
            createQuestionResponse({
              questionId: BROWSER_QUESTION_1_ID,
              session: {
                mode: 'tutor',

                deadlineAt: null,

                remainingMs: null,

                index: 0,
                total: 2,
                isMarkedForReview: false,
              },
            }),
          ),
        );
      mockBookmarksAndReview(
        createReviewResponse({
          mode: 'tutor',
          totalCount: 2,
          answeredCount: 0,
          markedCount: 0,
        }),
      );

      const screen = await render(<PracticeSessionPageModelSummaryProbe />);

      await expect
        .element(screen.getByTestId('load-status'))
        .toMatchTextContent('loading');
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
      expect(getNextQuestionMock).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(STANDARD_READ_TIMEOUT_MS);

      await expect
        .element(screen.getByTestId('load-status'))
        .toMatchTextContent('error');
      await expect
        .element(screen.getByTestId('error-message'))
        .toMatchTextContent('Request timed out. Please try again.');
      expect(getNextQuestionMock).not.toHaveBeenCalled();

      await screen.getByRole('button', { name: 'try-again' }).click();

      await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
      expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
      await expect
        .element(screen.getByTestId('load-status'))
        .toMatchTextContent('ready');
      await expect
        .element(screen.getByTestId('question-id'))
        .toMatchTextContent(BROWSER_QUESTION_1_ID);
    } finally {
      vi.useRealTimers();
    }
  });

  it('transitions to error when question loading throws', async () => {
    getSessionQuestionMock.mockRejectedValue(new Error('Question load failed'));
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 10,
        answeredCount: 0,
        markedCount: 0,
      }),
    );

    const screen = await render(<PracticeSessionPageModelHookProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent('Question load failed');
  });

  it('waits for the new session before showing a mode or keeping a navigator', async () => {
    mockExamReviewNavigationSession();
    getSessionQuestionMock.mockResolvedValueOnce(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'exam',
            index: 0,
            total: 3,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    const page = await renderExamPageModel();
    expect(page.result.current.sessionMode).toBe('exam');
    const next = crypto.randomUUID();
    const stage =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
    getSessionQuestionMock.mockReturnValueOnce(stage.promise);
    await page.rerender({ sessionId: next });
    await expect
      .poll(() => getSessionQuestionMock.mock.calls.at(-1))
      .toEqual([{ sessionId: next }]);
    expect(page.result.current.sessionMode).toBeNull();
    expect(page.result.current.question).toBeNull();
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalledWith({
      sessionId: next,
    });
    stage.resolve(ok({ stage: 'all-answered', mode: 'tutor' }));
    await expect.poll(() => page.result.current.sessionMode).toBe('tutor');
    expect(page.result.current.sessionInfo).toBeNull();
    expect(page.result.current.examTimer).toBeUndefined();
    expect(page.result.current.navigator).toBeNull();
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalledWith({
      sessionId: next,
    });
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it('retries a timed-out results read without asking for another question', async () => {
    vi.useFakeTimers();
    try {
      const summary = mockCompletedTutorSession(BROWSER_SESSION_ID);
      const delayed =
        createDeferred<
          Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
        >();
      getPracticeSessionSummaryMock.mockReturnValueOnce(delayed.promise);
      const screen = await render(<PracticeSessionPageModelSummaryProbe />);
      await expect
        .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
        .toBe(1);
      await vi.advanceTimersByTimeAsync(STANDARD_READ_TIMEOUT_MS);
      await expect
        .element(screen.getByTestId('error-message'))
        .toHaveTextContent('Request timed out. Please try again.');
      await screen.getByRole('button', { name: 'try-again' }).click();
      await expect
        .element(screen.getByTestId('summary-session-id'))
        .toHaveTextContent(summary.sessionId);
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
      delayed.resolve(errorResult('INTERNAL_ERROR', 'Late failure'));
      await vi.advanceTimersByTimeAsync(0);
      await expect
        .element(screen.getByTestId('active-view'))
        .toHaveTextContent('summary');
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads another session from review without carrying the review screen over', async () => {
    mockExamReviewNavigationSession();
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'exam' }),
    );
    const page = await renderSessionPageModel();
    await expect
      .poll(() => page.result.current.review?.sessionId)
      .toBe(BROWSER_SESSION_ID);
    const next = crypto.randomUUID();
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'tutor' }),
    );
    await page.rerender({ sessionId: next });
    await expect.poll(() => page.result.current.sessionMode).toBe('tutor');
    expect(page.result.current.review).toBeNull();
    expect(page.result.current.reviewLoadState?.status).toBe('idle');
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it('can retry a failed read after returning to a completed session', async () => {
    const summary = mockCompletedTutorSession(BROWSER_SESSION_ID);
    const page = await renderSessionPageModel();
    await expect.poll(() => page.result.current.summary).toEqual(summary);
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'tutor' }),
    );
    const next = crypto.randomUUID();
    await page.rerender({ sessionId: next });
    await expect.poll(() => page.result.current.summary).toBeNull();
    await expect.poll(() => page.result.current.loadState.status).toBe('ready');
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalledWith({
      sessionId: next,
    });
    getSessionQuestionMock.mockRejectedValueOnce(new Error('Offline'));
    await page.rerender({ sessionId: BROWSER_SESSION_ID });
    await expect
      .poll(() => page.result.current.loadState)
      .toEqual({ status: 'error', message: 'Offline' });
    page.result.current.onTryAgain();
    await expect.poll(() => page.result.current.summary).toEqual(summary);
  });
});
