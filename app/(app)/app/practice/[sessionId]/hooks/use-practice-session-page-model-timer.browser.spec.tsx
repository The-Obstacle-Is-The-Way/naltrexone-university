import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';

import {
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import { createSummary } from './use-practice-session-exam-results-continuity.fixtures';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_CHOICE_2_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  CHOICE_3,
  errorResult,
  finalizeExamAnswersMock,
  getNextQuestionMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getPracticeSessionTimingMock,
  mockBookmarksAndReview,
  mockCompletedTutorSession,
  PracticeSessionPageModelNavigationProbe,
  PracticeSessionPageModelReviewProbe,
  PracticeSessionPageModelViewProbe,
  renderExamPageModel,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

function mockActiveTimedExam(deadlineAt: string) {
  getPracticeSessionTimingMock.mockImplementation(async () =>
    ok({
      deadlineAt,
      remainingMs: Math.max(0, Date.parse(deadlineAt) - Date.now()),
    }),
  );
  getPracticeSessionSummaryMock.mockResolvedValue(
    errorResult('CONFLICT', 'Practice session has not ended'),
  );
  getNextQuestionMock.mockResolvedValue(
    ok(
      createQuestionResponse({
        questionId: BROWSER_QUESTION_1_ID,
        choices: [CHOICE_1, CHOICE_2, CHOICE_3],
        session: {
          mode: 'exam',
          deadlineAt,
          remainingMs: Math.max(0, Date.parse(deadlineAt) - Date.now()),
          index: 0,
          total: 1,
          isMarkedForReview: false,
        },
      }),
    ),
  );
  mockBookmarksAndReview(
    createReviewResponse({
      mode: 'exam',
      totalCount: 1,
      answeredCount: 0,
      markedCount: 0,
      rows: [createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 })],
    }),
  );
}

function mockExpiredDraftSave() {
  saveExamDraftAnswerMock.mockResolvedValue(
    errorResult('CONFLICT', 'Exam time has expired', {
      reason: 'exam_time_expired',
    }),
  );
}

function hasSelectedFinalDraft(input: unknown): boolean {
  const finalDraftAnswer =
    typeof input === 'object' && input !== null && 'finalDraftAnswer' in input
      ? (
          input as {
            finalDraftAnswer?: {
              questionId?: unknown;
              selectedChoiceId?: unknown;
            };
          }
        ).finalDraftAnswer
      : null;

  return (
    finalDraftAnswer?.questionId === BROWSER_QUESTION_1_ID &&
    finalDraftAnswer.selectedChoiceId === BROWSER_CHOICE_1_ID
  );
}

function finalizedExam(answered: number) {
  return ok({
    sessionId: BROWSER_SESSION_ID,
    endedAt: '2026-05-22T12:01:12.000Z',
    mode: 'exam' as const,
    questionCount: 1,
    totals: {
      answered,
      scored: 1,
      correct: 0,
      accuracy: 0,
      durationSeconds: 72,
    },
  });
}

function mockFinalizeSummary(input: { answered?: number } = {}) {
  finalizeExamAnswersMock.mockResolvedValue(finalizedExam(input.answered ?? 0));
}

function mockFinalizeSummaryFromFinalFlush() {
  finalizeExamAnswersMock.mockImplementation(async (input: unknown) =>
    finalizedExam(hasSelectedFinalDraft(input) ? 1 : 0),
  );
}

describe('usePracticeSessionPageModel timer expiry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('grades a locally selected exam answer at timer expiry without waiting on a draft save', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    mockFinalizeSummaryFromFinalFlush();
    // A save that never answers: the expiry flush must not wait on it.
    saveExamDraftAnswerMock.mockImplementation(() => new Promise(() => {}));

    const screen = await render(<PracticeSessionPageModelReviewProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();

    await vi.advanceTimersByTimeAsync(1_000);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('1');
    expect(saveExamDraftAnswerMock).not.toHaveBeenCalled();
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledWith(
      expect.objectContaining({
        finalDraftAnswer: expect.objectContaining({
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      }),
    );

    await vi.advanceTimersByTimeAsync(3_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  });

  it.each([5, 20])(
    'forwards the final draft when the browser clock is %i seconds fast and the save fails',
    async (skewSeconds) => {
      vi.useFakeTimers();
      const serverNowMs = Date.parse('2026-05-22T12:00:00.000Z');
      vi.setSystemTime(serverNowMs);
      mockActiveTimedExam('2026-05-22T12:00:01.000Z');
      saveExamDraftAnswerMock.mockResolvedValue(
        errorResult('INTERNAL_ERROR', 'Draft save failed'),
      );
      getPracticeSessionTimingMock.mockResolvedValue(
        ok({
          deadlineAt: '2026-05-22T12:00:01.000Z',
          remainingMs: 1_000,
        }),
      );
      mockFinalizeSummaryFromFinalFlush();
      const screen = await render(<PracticeSessionPageModelReviewProbe />);
      await expect
        .element(screen.getByTestId('active-view'))
        .toMatchTextContent('question');
      await screen.getByRole('button', { name: 'select-choice-1' }).click();

      vi.setSystemTime(serverNowMs + skewSeconds * 1_000);
      window.dispatchEvent(new Event('focus'));
      await expect
        .poll(() => getPracticeSessionTimingMock.mock.calls.length)
        .toBe(2);
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);

      await expect
        .poll(() => finalizeExamAnswersMock.mock.calls.length)
        .toBe(1);
      await expect
        .element(screen.getByTestId('summary-answered-count'))
        .toHaveTextContent('1');
      await expect
        .element(screen.getByTestId('load-status'))
        .toHaveTextContent('ready');
      expect(finalizeExamAnswersMock).toHaveBeenCalledWith(
        expect.objectContaining({
          finalDraftAnswer: expect.objectContaining({
            questionId: BROWSER_QUESTION_1_ID,
            selectedChoiceId: BROWSER_CHOICE_1_ID,
          }),
        }),
      );
    },
  );

  it('sends a final draft after a backgrounded exam resumes beyond grace so the server decides its cutoff', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    mockFinalizeSummary();

    const screen = await render(<PracticeSessionPageModelReviewProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();

    vi.setSystemTime(new Date('2026-05-22T12:00:20.000Z'));
    window.dispatchEvent(new Event('focus'));

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('0');
    expect(saveExamDraftAnswerMock).not.toHaveBeenCalled();
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledWith(
      expect.objectContaining({
        finalDraftAnswer: expect.objectContaining({
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      }),
    );
  });

  it('resynchronizes a premature expiry without losing the selection after a failed save', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    const deadlineAt = '2026-05-22T12:00:01.000Z';
    mockActiveTimedExam(deadlineAt);
    getPracticeSessionTimingMock
      .mockResolvedValueOnce(ok({ deadlineAt, remainingMs: 1_000 }))
      .mockResolvedValueOnce(ok({ deadlineAt, remainingMs: 2_000 }));
    saveExamDraftAnswerMock.mockResolvedValue(
      errorResult('INTERNAL_ERROR', 'Save failed'),
    );
    mockFinalizeSummaryFromFinalFlush();
    finalizeExamAnswersMock.mockResolvedValueOnce(
      errorResult('CONFLICT', 'Exam time has not expired', {
        reason: 'exam_not_expired',
      }),
    );
    const screen = await render(<PracticeSessionPageModelReviewProbe />);
    await expect
      .element(screen.getByTestId('active-view'))
      .toHaveTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    const summaryReadCount = getPracticeSessionSummaryMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    await expect
      .element(screen.getByTestId('load-status'))
      .toHaveTextContent('ready');
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(
      summaryReadCount,
    );
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ onlyIfExpired: true }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toHaveTextContent('1');
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
    const first = finalizeExamAnswersMock.mock.calls[0]?.[0];
    const second = finalizeExamAnswersMock.mock.calls[1]?.[0];
    expect(hasSelectedFinalDraft(first)).toBe(true);
    expect(hasSelectedFinalDraft(second)).toBe(true);
  });

  it('uses expiry-only finalization when the exam has no answerable question', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    const deadlineAt = '2026-05-22T12:00:01.000Z';
    mockActiveTimedExam(deadlineAt);
    getNextQuestionMock.mockResolvedValue(
      ok({
        unavailable: true,
        availability: 'retired',
        countsIfEndedNow: false,
        questionId: BROWSER_QUESTION_1_ID,
        session: {
          sessionId: BROWSER_SESSION_ID,
          mode: 'exam',
          index: 0,
          total: 1,
          deadlineAt,
          remainingMs: 1_000,
          isMarkedForReview: false,
        },
      }),
    );
    mockFinalizeSummary();
    await render(<PracticeSessionPageModelReviewProbe />);
    await expect
      .poll(() => getPracticeSessionTimingMock.mock.calls.length)
      .toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect.poll(() => finalizeExamAnswersMock.mock.calls.length).toBe(1);
    expect(finalizeExamAnswersMock).toHaveBeenLastCalledWith({
      sessionId: BROWSER_SESSION_ID,
      idempotencyKey: expect.any(String),
      onlyIfExpired: true,
    });
  });

  it('keeps the choice at zero through a failed finalization and retry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    mockFinalizeSummaryFromFinalFlush();
    finalizeExamAnswersMock.mockResolvedValueOnce(
      errorResult('INTERNAL_ERROR', 'Finalize failed'),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    const first = screen.getByRole('radio', { name: 'Option A' });
    const second = screen.getByRole('radio', { name: 'Option B' });
    await first.click();
    await expect.element(second).toBeEnabled();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Finalize failed');
    const other = second.element();
    if (!(other instanceof HTMLElement)) throw new Error('Missing choice');
    const disabledAtZero = other.matches(':disabled');
    other.click();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect.poll(() => finalizeExamAnswersMock.mock.calls.length).toBe(2);
    const atZero = {
      questionId: BROWSER_QUESTION_1_ID,
      selectedChoiceId: BROWSER_CHOICE_1_ID,
      cumulativeMs: 1_000,
    };
    expect(finalizeExamAnswersMock.mock.calls).toMatchObject([
      [{ finalDraftAnswer: atZero }],
      [{ finalDraftAnswer: atZero }],
    ]);
    expect(disabledAtZero).toBe(true);
  });

  it('keeps the draft frozen when a positive sample requested before zero arrives during submission', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    const deadlineAt = '2026-05-22T12:00:01.000Z';
    mockActiveTimedExam(deadlineAt);
    const oldTiming =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionTimingMock>>
      >();
    getPracticeSessionTimingMock.mockReturnValueOnce(oldTiming.promise);
    const first =
      createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
    mockFinalizeSummaryFromFinalFlush();
    finalizeExamAnswersMock.mockReturnValueOnce(first.promise);
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);

    oldTiming.resolve(ok({ deadlineAt, remainingMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(0);
    first.resolve(errorResult('INTERNAL_ERROR', 'Finalize failed'));
    await vi.advanceTimersByTimeAsync(0);
    const other = screen.getByRole('radio', { name: 'Option B' });
    await expect.element(other).toBeDisabled();
    await vi.advanceTimersByTimeAsync(1_000);

    const atZero = {
      questionId: BROWSER_QUESTION_1_ID,
      selectedChoiceId: BROWSER_CHOICE_1_ID,
      cumulativeMs: 1_000,
    };
    expect(finalizeExamAnswersMock.mock.calls).toMatchObject([
      [{ finalDraftAnswer: atZero }],
      [{ finalDraftAnswer: atZero }],
    ]);
  });

  it('shows an unexpected failure at zero and retries the captured choice', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    mockFinalizeSummaryFromFinalFlush();

    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    const uuid = vi.spyOn(crypto, 'randomUUID');
    try {
      const failure = errorResult('INTERNAL_ERROR', 'Finalize failed');
      finalizeExamAnswersMock
        .mockImplementationOnce(async () => {
          // The action returned, but preparing a fresh key failed. The
          // server will replay the cached error for the original key.
          uuid.mockImplementationOnce(() => {
            throw new Error('Failed to prepare a new request');
          });
          return failure;
        })
        .mockResolvedValueOnce(failure);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect
        .element(screen.getByRole('alert'))
        .toMatchTextContent(
          'Could not submit your exam. Retrying automatically.',
        );
      await vi.advanceTimersByTimeAsync(1_000);
      await expect
        .element(screen.getByRole('alert'))
        .toMatchTextContent('Finalize failed');
      await vi.advanceTimersByTimeAsync(4_000);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      const attempt = {
        sessionId: BROWSER_SESSION_ID,
        onlyIfExpired: true,
        idempotencyKey: expect.any(String),
        finalDraftAnswer: {
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: BROWSER_CHOICE_1_ID,
          cumulativeMs: 1_000,
        },
      };
      const calls = finalizeExamAnswersMock.mock.calls;
      expect(calls).toEqual([[attempt], [attempt], [attempt]]);
      expect(calls[1]).toEqual(calls[0]);
      expect(calls[2]).not.toEqual(calls[0]);
    } finally {
      uuid.mockRestore();
    }
  });

  it('does not replace the new session with late results from an expired exam', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    const pending =
      createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
    finalizeExamAnswersMock.mockReturnValueOnce(pending.promise);
    const page = await renderExamPageModel();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);

    const next = mockCompletedTutorSession();
    await page.rerender({ sessionId: next.sessionId });
    await expect
      .poll(() => page.result.current.summary?.sessionId)
      .toBe(next.sessionId);
    pending.resolve(
      ok(
        createSummary({
          sessionId: BROWSER_SESSION_ID,
          endedAt: '2026-05-22T12:00:01.000Z',
          questionCount: 1,
          totals: {
            answered: 0,
            scored: 1,
            correct: 0,
            accuracy: 0,
            durationSeconds: 72,
          },
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    await page.rerender({ sessionId: next.sessionId });
    expect(page.result.current.summary).toEqual(next);
  });

  it('allows changes again when the server corrects a premature expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    const deadlineAt = '2026-05-22T12:00:01.000Z';
    mockActiveTimedExam(deadlineAt);
    getPracticeSessionTimingMock
      .mockResolvedValueOnce(ok({ deadlineAt, remainingMs: 1_000 }))
      .mockResolvedValueOnce(ok({ deadlineAt, remainingMs: 2_000 }));
    finalizeExamAnswersMock.mockResolvedValueOnce(
      errorResult('CONFLICT', 'Exam time has not expired', {
        reason: 'exam_not_expired',
      }),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect
      .poll(() => getPracticeSessionTimingMock.mock.calls.length)
      .toBe(2);
    const second = screen.getByRole('radio', { name: 'Option B' });
    await second.click();
    await expect.element(second).toBeChecked();
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    mockFinalizeSummary({ answered: 1 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock.mock.calls[1]?.[0]).toMatchObject({
      finalDraftAnswer: { selectedChoiceId: BROWSER_CHOICE_2_ID },
    });
  });

  it('retries timer expiry finalization after a failed attempt with a null-selection draft', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    finalizeExamAnswersMock
      .mockResolvedValueOnce(errorResult('INTERNAL_ERROR', 'Finalize failed'))
      .mockResolvedValueOnce(
        ok({
          sessionId: BROWSER_SESSION_ID,
          endedAt: '2026-05-22T12:01:12.000Z',
          mode: 'exam',
          questionCount: 1,
          totals: {
            answered: 0,
            scored: 1,
            correct: 0,
            accuracy: 0,
            durationSeconds: 72,
          },
        }),
      );

    const screen = await render(<PracticeSessionPageModelReviewProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');

    await vi.advanceTimersByTimeAsync(1_000);
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        finalDraftAnswer: expect.objectContaining({
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: null,
        }),
      }),
    );

    await vi.advanceTimersByTimeAsync(1_000);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
  });

  it('manual Review & Submit after expiry proceeds to finalization after a rejected draft save', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:01.000Z');
    mockFinalizeSummary();
    mockExpiredDraftSave();

    const screen = await render(<PracticeSessionPageModelReviewProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    vi.setSystemTime(new Date('2026-05-22T12:00:02.000Z'));

    await screen.getByRole('button', { name: 'review-answers' }).click();

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(
      hasSelectedFinalDraft(finalizeExamAnswersMock.mock.calls[0]?.[0]),
    ).toBe(true);
  });

  it('manual Review & Submit trusts a server-expired draft save when the browser clock is behind', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:30.000Z');
    mockFinalizeSummaryFromFinalFlush();
    mockExpiredDraftSave();

    const screen = await render(<PracticeSessionPageModelReviewProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();

    await screen.getByRole('button', { name: 'review-answers' }).click();

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('1');
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledWith(
      expect.objectContaining({
        finalDraftAnswer: expect.objectContaining({
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      }),
    );
  });

  it('flushes the on-screen answer when the server refuses a mark after its deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:30.000Z');
    mockFinalizeSummaryFromFinalFlush();
    setPracticeSessionQuestionMarkMock.mockResolvedValue(
      errorResult('CONFLICT', 'Exam time has expired', {
        reason: 'exam_time_expired',
      }),
    );

    const screen = await render(<PracticeSessionPageModelReviewProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();

    await screen
      .getByRole('button', { name: 'toggle-mark-for-review' })
      .click();

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('1');
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the corrected countdown when a refused draft save forced zero and the next timing read fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    const deadlineAt = '2026-05-22T12:01:12.000Z';
    mockActiveTimedExam(deadlineAt);
    mockExpiredDraftSave();
    mockFinalizeSummary({ answered: 1 });
    finalizeExamAnswersMock.mockImplementationOnce(async () => {
      getPracticeSessionReviewMock.mockClear();
      getPracticeSessionTimingMock
        .mockClear()
        .mockResolvedValueOnce(ok({ deadlineAt, remainingMs: 2_000 }))
        .mockResolvedValue(errorResult('INTERNAL_ERROR', 'Timing unavailable'));
      return errorResult('CONFLICT', 'Exam time has not expired', {
        reason: 'exam_not_expired',
      });
    });
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await vi.advanceTimersByTimeAsync(70_000);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    const timer = screen.getByRole('timer');
    const second = screen.getByRole('radio', { name: 'Option B' });
    await expect.element(second).toBeEnabled();
    // The correction alone must not queue more actions ahead of submission.
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalled();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(2);
    // A retrying text assertion could pass as the wrong countdown ticks down.
    expect(timer.element().textContent).toContain('0:02');
    await second.click();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect.element(timer).toMatchTextContent('0:01');
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock.mock.calls[1]?.[0]).toMatchObject({
      finalDraftAnswer: { selectedChoiceId: BROWSER_CHOICE_2_ID },
    });
  });

  it('next-question trusts a server-expired draft save when the browser clock is behind', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:30.000Z');
    mockFinalizeSummaryFromFinalFlush();
    mockExpiredDraftSave();

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();

    await screen.getByRole('button', { name: 'next-question' }).click();

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('1');
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledWith(
      expect.objectContaining({
        finalDraftAnswer: expect.objectContaining({
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      }),
    );
    expect(getNextQuestionMock).toHaveBeenCalledTimes(1);
  });

  it('explicit navigation trusts a server-expired draft save when the browser clock is behind', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
    mockActiveTimedExam('2026-05-22T12:00:30.000Z');
    mockFinalizeSummaryFromFinalFlush();
    mockExpiredDraftSave();

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();

    await screen.getByRole('button', { name: 'navigate-question-1' }).click();

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('1');
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(finalizeExamAnswersMock).toHaveBeenCalledWith(
      expect.objectContaining({
        finalDraftAnswer: expect.objectContaining({
          questionId: BROWSER_QUESTION_1_ID,
          selectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      }),
    );
    expect(getNextQuestionMock).toHaveBeenCalledTimes(1);
  });
});
