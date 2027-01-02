import { Activity } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { advanceClockTo } from '@/tests/test-helpers/advance-clock-to';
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
  getBookmarkQuestionIdsMock,
  getCompletedSessionQuestionsWithFeedbackMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getPracticeSessionTimingMock,
  getSessionQuestionMock,
  missingSession,
  mockBookmarksAndReview,
  PracticeSessionPageModelViewProbe,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

// Next keeps recently visited routes mounted inside a hidden Activity.
function sessionPage(mode: 'visible' | 'hidden') {
  return (
    <Activity mode={mode}>
      <PracticeSessionPageModelViewProbe />
    </Activity>
  );
}

function examReview(isAnswered = false, total = 1) {
  return createReviewResponse({
    mode: 'exam',
    totalCount: total,
    answeredCount: isAnswered ? 1 : 0,
    markedCount: 0,
    rows: [BROWSER_QUESTION_1_ID, BROWSER_QUESTION_2_ID]
      .slice(0, total)
      .map((questionId, index) =>
        createReviewRow({
          questionId,
          order: index + 1,
          isAnswered: isAnswered && index === 0,
        }),
      ),
  });
}

function startExam({ remainingMs = 72_000, total = 1 } = {}) {
  const item = ok(
    createQuestionResponse({
      questionId: BROWSER_QUESTION_1_ID,
      choices: [CHOICE_1, CHOICE_2],
      session: {
        mode: 'exam',
        remainingMs,
        total,
        index: 0,
        isMarkedForReview: false,
      },
    }),
  );
  getSessionQuestionMock.mockResolvedValue(item);
  mockBookmarksAndReview(examReview(false, total));
  return item;
}

function completedExam() {
  const summary = createSummary({
    sessionId: BROWSER_SESSION_ID,
    questionCount: 1,
    totals: {
      answered: 1,
      scored: 1,
      correct: 1,
      accuracy: 1,
      durationSeconds: 60,
    },
  });
  const row = createPostExamReviewRow({
    questionId: BROWSER_QUESTION_1_ID,
    order: 1,
  });
  getCompletedSessionQuestionsWithFeedbackMock.mockResolvedValue(
    ok({
      ...createPostExamReview(row),
      sessionId: BROWSER_SESSION_ID,
    }),
  );
  finalizeExamAnswersMock.mockResolvedValue(ok(summary));
  getPracticeSessionSummaryMock.mockResolvedValue(ok(summary));
  const endedReview = {
    ...examReview(true),
    endedAt: summary.endedAt,
    rows: [
      createReviewRow({
        questionId: BROWSER_QUESTION_1_ID,
        order: 1,
        isAnswered: true,
        isCorrect: true,
      }),
    ],
  };
  mockBookmarksAndReview(endedReview);
  getSessionQuestionMock.mockResolvedValue(ok({ stage: 'over', mode: 'exam' }));
  return ok(summary);
}

type Screen = Awaited<ReturnType<typeof render>>;

async function openExam(total = 1) {
  startExam({ total });
  const screen = await render(sessionPage('visible'));
  await expect
    .element(screen.getByTestId('navigator-load-status'))
    .toHaveTextContent('ready');
  return screen;
}

async function openReview(review: 'open' | 'unavailable' = 'open') {
  const screen = await openExam();
  if (review === 'unavailable') {
    getPracticeSessionReviewMock.mockResolvedValueOnce(
      errorResult('INTERNAL_ERROR', 'Review unavailable'),
    );
  }
  await screen.getByRole('button', { name: 'Review & Submit' }).click();
  await expect
    .element(
      review === 'open'
        ? screen.getByRole('heading', { name: 'Review & Submit' })
        : screen.getByText('Review unavailable'),
    )
    .toBeVisible();
  return screen;
}

async function submitAndHold(screen: Screen) {
  const submission =
    createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
  finalizeExamAnswersMock.mockReturnValueOnce(submission.promise);
  await screen.getByRole('button', { name: 'Submit exam' }).click();
  await screen.getByRole('button', { name: 'Confirm submit' }).click();
  await expect.poll(() => finalizeExamAnswersMock.mock.calls.length).toBe(1);
  return submission;
}

/** Lets the page finish with a reply before the next step. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve));
}

describe('returning to a cached session', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a new choice when the previous visit returns its manual review', async () => {
    startExam();
    const screen = await render(sessionPage('visible'));
    await expect
      .element(screen.getByTestId('navigator-load-status'))
      .toHaveTextContent('ready');
    const read =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionReviewMock>>
      >();
    getPracticeSessionReviewMock.mockReturnValueOnce(read.promise);
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect.element(screen.getByText('Loading review...')).toBeVisible();
    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    const option = screen.getByRole('radio', { name: 'Option B' });
    await option.click();
    read.resolve(ok(examReview()));
    await read.promise;
    await screen.rerender(sessionPage('visible'));
    await expect.element(option).toBeChecked();
    await expect
      .element(screen.getByTestId('active-view'))
      .toHaveTextContent('question');
  });

  it('is already loading when the page reappears, not out of questions', async () => {
    startExam();
    const screen = await render(sessionPage('visible'));
    await expect
      .element(screen.getByRole('radio', { name: 'Option A' }))
      .toBeVisible();

    // What the hidden page holds is the first thing a returning learner sees.
    await screen.rerender(sessionPage('hidden'));
    await expect
      .element(screen.getByText('Loading question…'))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText('No more questions found.'))
      .not.toBeInTheDocument();
  });

  it('waits for the new stage before reloading the navigator on return', async () => {
    const item = startExam();
    const screen = await render(sessionPage('visible'));
    const navigator = screen.getByTestId('navigator-load-status');
    await expect.element(navigator).toHaveTextContent('ready');
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(1);
    const timingCalls = getPracticeSessionTimingMock.mock.calls.length;
    await screen.rerender(sessionPage('hidden'));
    const stage =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
    getSessionQuestionMock.mockReturnValueOnce(stage.promise);
    await screen.rerender(sessionPage('visible'));
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(timingCalls);
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(1);
    stage.resolve(item);
    await expect.element(navigator).toHaveTextContent('ready');
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(2);
  });

  it('loads results after leaving a submitted exam on its post-exam review', async () => {
    startExam();
    const screen = await render(sessionPage('visible'));
    await expect
      .element(screen.getByTestId('navigator-load-status'))
      .toHaveTextContent('ready');
    await screen.getByRole('radio', { name: 'Option A' }).click();
    mockBookmarksAndReview(examReview(true));
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await screen.getByRole('button', { name: 'Submit exam' }).click();
    completedExam();
    await screen.getByRole('button', { name: 'Confirm submit' }).click();
    await expect
      .element(screen.getByTestId('active-view'))
      .toHaveTextContent('post-exam-review');
    await expect
      .element(screen.getByRole('heading', { name: 'Exam complete' }))
      .toBeVisible();

    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledExactlyOnceWith({
      sessionId: BROWSER_SESSION_ID,
    });
  });

  it('waits for the new stage after View Summary without reusing the previous breakdown', async () => {
    completedExam();
    const screen = await render(sessionPage('visible'));
    const heading = screen.getByRole('heading', { name: 'Session Summary' });
    await screen.getByRole('button', { name: 'Review Answers' }).click();
    await screen.getByRole('button', { name: 'View Summary' }).first().click();
    await expect.element(heading).toBeVisible();
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
    const reviews = getPracticeSessionReviewMock.mock.calls.length;
    await screen.rerender(sessionPage('hidden'));

    const stage =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
    getSessionQuestionMock.mockReturnValueOnce(stage.promise);
    await screen.rerender(sessionPage('visible'));
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(reviews);
    stage.resolve(ok({ stage: 'over', mode: 'exam' }));
    await expect.element(heading).toBeVisible();
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(reviews + 1);
  });

  it("keeps a half-written report in an exam's review", async () => {
    completedExam();
    const screen = await render(sessionPage('visible'));
    const review = screen.getByRole('button', { name: 'Review Answers' });
    const giveFeedback = screen.getByRole('button', { name: 'Give feedback' });
    const details = screen.getByRole('textbox', { name: /Add details/ });
    await review.click();
    await giveFeedback.click();
    await details.fill('The stem does not say');

    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await review.click();
    await giveFeedback.click();
    await expect.element(details).toHaveValue('The stem does not say');
  });

  it('ignores a results failure from the previous visit after reopening an ended exam', async () => {
    completedExam();
    const summary =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockReturnValueOnce(summary.promise);
    const screen = await render(sessionPage('visible'));
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    summary.reject(new Error('Previous visit offline'));
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['succeeds', 'fails'])(
    'can mark the question again after a mark left behind %s',
    async (outcome) => {
      startExam();
      const mark =
        createDeferred<
          Awaited<ReturnType<typeof setPracticeSessionQuestionMarkMock>>
        >();
      setPracticeSessionQuestionMarkMock.mockReturnValueOnce(mark.promise);
      const screen = await render(sessionPage('visible'));
      const button = screen.getByRole('button', { name: 'Mark for review' });
      await button.click();
      await expect.element(button).toBeDisabled();

      await screen.rerender(sessionPage('hidden'));
      if (outcome === 'fails') mark.reject(new Error('Mark failed offline'));
      else
        mark.resolve(
          ok({ questionId: BROWSER_QUESTION_1_ID, markedForReview: true }),
        );
      await mark.promise.catch(() => undefined);
      await settle();

      await screen.rerender(sessionPage('visible'));
      await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
      await expect.element(button).toBeEnabled();
    },
  );

  it('shows a mark made just before leaving a question with an unsaved choice', async () => {
    const screen = await openExam();
    const mark =
      createDeferred<
        Awaited<ReturnType<typeof setPracticeSessionQuestionMarkMock>>
      >();
    setPracticeSessionQuestionMarkMock.mockReturnValueOnce(mark.promise);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.getByRole('button', { name: 'Mark for review' }).click();
    await screen.rerender(sessionPage('hidden'));
    const { rows, ...list } = examReview();
    getPracticeSessionReviewMock.mockResolvedValue(
      ok({
        ...list,
        markedCount: 1,
        rows: rows.map((row) => ({ ...row, markedForReview: true })),
      }),
    );
    mark.resolve(
      ok({ questionId: BROWSER_QUESTION_1_ID, markedForReview: true }),
    );
    await settle();

    await screen.rerender(sessionPage('visible'));
    await expect
      .element(screen.getByRole('button', { name: 'Unmark review' }))
      .toBeEnabled();
  });

  it('keeps the choice, and says so, when a save from an earlier visit fails after the return', async () => {
    const screen = await openExam();
    const save =
      createDeferred<Awaited<ReturnType<typeof saveExamDraftAnswerMock>>>();
    saveExamDraftAnswerMock.mockReturnValueOnce(save.promise);
    const choice = screen.getByRole('radio', { name: 'Option A' });
    await choice.click();
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect.poll(() => saveExamDraftAnswerMock.mock.calls.length).toBe(1);
    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));

    save.reject(new Error('Previous save failed'));

    await expect
      .element(screen.getByText('Previous save failed'))
      .toBeVisible();
    await expect.element(choice).toBeChecked();
    await expect
      .element(screen.getByRole('button', { name: 'Review & Submit' }))
      .toBeEnabled();
    await expect
      .element(screen.getByTestId('active-view'))
      .toHaveTextContent('question');
  });

  it('keeps an unsaved choice and the time spent on it, not the time away', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const screen = await openExam();
    const choice = screen.getByRole('radio', { name: 'Option A' });
    await choice.click();
    now += 5_000;
    await screen.rerender(sessionPage('hidden'));
    now += 10_000;
    await screen.rerender(sessionPage('visible'));
    await expect.element(choice).toBeChecked();

    now += 3_000;
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    expect(saveExamDraftAnswerMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        selectedChoiceId: BROWSER_CHOICE_1_ID,
        cumulativeMs: 8_000,
      }),
    );
  });

  it('times the next question from when it opens, not from before an absence', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const screen = await openExam(2);
    await screen.getByRole('radio', { name: 'Option A' }).click();
    now += 5_000;
    await screen.rerender(sessionPage('hidden'));
    now += 10_000;
    await screen.rerender(sessionPage('visible'));

    getSessionQuestionMock.mockResolvedValue(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_2_ID,
          choices: [CHOICE_1, CHOICE_2],
          session: {
            mode: 'exam',
            total: 2,
            index: 1,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    await screen.getByRole('button', { name: 'Next' }).click();
    await expect.element(screen.getByText('Question 2 of 2')).toBeVisible();
    await screen.getByRole('radio', { name: 'Option B' }).click();
    now += 3_000;
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    expect(saveExamDraftAnswerMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        questionId: BROWSER_QUESTION_2_ID,
        cumulativeMs: 3_000,
      }),
    );
  });

  it('reads the question again on a later return, once its choice is saved', async () => {
    const screen = await openExam();
    const choice = screen.getByRole('radio', { name: 'Option A' });
    await choice.click();
    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await expect
      .element(screen.getByTestId('navigator-load-status'))
      .toHaveTextContent('ready');
    getPracticeSessionReviewMock.mockReturnValueOnce(new Promise(() => {}));
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect.element(screen.getByText('Loading review...')).toBeVisible();

    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await expect.element(choice).toBeEnabled();
  });

  it('shows a clock that kept running while the learner was away', async () => {
    vi.useFakeTimers();
    const startedAtMs = Date.now();
    const screen = await openExam();
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await expect.element(screen.getByRole('timer')).toMatchTextContent('1:1');
    await screen.rerender(sessionPage('hidden'));
    await advanceClockTo(startedAtMs + 30_000);
    await screen.rerender(sessionPage('visible'));
    await expect.element(screen.getByRole('timer')).toMatchTextContent('0:4');
  });

  it('closes an exam that the learner abandoned while away (BUG-405)', async () => {
    vi.useFakeTimers();
    const startedAtMs = Date.now();
    const screen = await openExam();
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.rerender(sessionPage('hidden'));
    getPracticeSessionTimingMock.mockResolvedValue(missingSession);
    finalizeExamAnswersMock.mockResolvedValue(missingSession);

    await screen.rerender(sessionPage('visible'));

    await expect
      .element(screen.getByText('Practice session not found'))
      .toBeVisible();
    await expect.element(screen.getByRole('timer')).not.toBeInTheDocument();
    await advanceClockTo(startedAtMs + 120_000);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it.each(['before', 'during', 'after'])(
    'submits the choice first on return when the learner leaves %s the submission at zero',
    {
      meta: {
        ruleProof: {
          file: 'app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-cached.browser.spec.tsx',
          title:
            'submits the choice first on return when the learner leaves %s the submission at zero',
        },
      },
    },
    async (left) => {
      vi.useFakeTimers();
      const startedAtMs = Date.now();
      // A faked clock runs on while a click waits, so leave time for the click.
      startExam({ remainingMs: 5_000 });
      const screen = await render(sessionPage('visible'));
      await screen.getByRole('radio', { name: 'Option A' }).click();
      const submission =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      if (left !== 'before') {
        finalizeExamAnswersMock.mockReturnValueOnce(submission.promise);
        await advanceClockTo(startedAtMs + 5_000);
        expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      }
      if (left === 'after') {
        submission.resolve(errorResult('INTERNAL_ERROR', 'Submission failed'));
        await expect
          .element(screen.getByText('Submission failed'))
          .toBeVisible();
      }
      await screen.rerender(sessionPage('hidden'));
      const results = completedExam();
      if (left === 'during') submission.resolve(results);
      await advanceClockTo(startedAtMs + 11_000);
      finalizeExamAnswersMock.mockClear();
      getBookmarkQuestionIdsMock.mockClear();
      getPracticeSessionReviewMock.mockClear();

      await screen.rerender(sessionPage('visible'));
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      // The server accepts the choice for a few seconds only.
      expect(finalizeExamAnswersMock).toHaveBeenCalledBefore(
        getBookmarkQuestionIdsMock,
      );
      expect(finalizeExamAnswersMock).toHaveBeenCalledBefore(
        getPracticeSessionReviewMock,
      );
      expect(finalizeExamAnswersMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          onlyIfExpired: true,
          finalDraftAnswer: expect.objectContaining({
            questionId: BROWSER_QUESTION_1_ID,
            selectedChoiceId: BROWSER_CHOICE_1_ID,
          }),
        }),
      );
      // At zero, reading a question grades the exam without this choice.
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['open', 1],
    ['open', 2],
    ['unavailable', 1],
    ['unavailable', 2],
  ] as const)(
    'returns an exam to its %s review, read again after %i absences',
    async (review, absences) => {
      const screen = await openReview(review);
      for (let left = 1; left < absences; left += 1) {
        await screen.rerender(sessionPage('hidden'));
        getPracticeSessionReviewMock.mockReturnValueOnce(new Promise(() => {}));
        await screen.rerender(sessionPage('visible'));
        await expect
          .element(screen.getByText('Loading review...'))
          .toBeVisible();
      }
      await screen.rerender(sessionPage('hidden'));
      mockBookmarksAndReview(examReview(true));
      await screen.rerender(sessionPage('visible'));
      await expect
        .element(
          screen.getByRole('button', { name: /Open question 1\..*Answered/ }),
        )
        .toBeEnabled();
      await expect
        .element(screen.getByRole('button', { name: 'Submit exam' }))
        .toBeEnabled();
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['open', 'unavailable'] as const)(
    'keeps a submission left running on its %s review, where a failure shows',
    async (review) => {
      const screen = await openReview(review);
      const submission = await submitAndHold(screen);
      await screen.rerender(sessionPage('hidden'));
      await screen.rerender(sessionPage('visible'));
      await expect
        .element(
          screen.getByText(
            review === 'open' ? 'Submitting…' : 'Loading review...',
          ),
        )
        .toBeVisible();

      submission.resolve(errorResult('INTERNAL_ERROR', 'Submission failed'));
      await expect.element(screen.getByText('Submission failed')).toBeVisible();
      await expect
        .element(screen.getByRole('button', { name: 'Submit exam' }))
        .toBeEnabled();
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['succeeds', 'fails'])(
    'catches up with a submission that %s while the learner is away',
    async (outcome) => {
      const screen = await openReview();
      const submission = await submitAndHold(screen);
      await screen.rerender(sessionPage('hidden'));
      submission.resolve(
        outcome === 'succeeds'
          ? completedExam()
          : errorResult('INTERNAL_ERROR', 'Submission failed'),
      );
      await submission.promise;
      await settle();

      await screen.rerender(sessionPage('visible'));
      await expect
        .element(
          outcome === 'succeeds'
            ? screen.getByRole('heading', { name: 'Session Summary' })
            : screen.getByRole('button', { name: 'Submit exam' }),
        )
        .toBeEnabled();
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );

  it('opens the next review when the read left behind by an earlier visit arrives first', async () => {
    const screen = await openExam();
    const reads = [0, 1].map(() =>
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionReviewMock>>
      >(),
    );
    const [earlier, latest] = reads;
    if (!earlier || !latest) throw new Error('Missing review read');
    const review = screen.getByRole('button', { name: 'Review & Submit' });
    getPracticeSessionReviewMock.mockReturnValueOnce(earlier.promise);
    await review.click();
    await expect.element(screen.getByText('Loading review...')).toBeVisible();
    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    await expect
      .element(screen.getByTestId('navigator-load-status'))
      .toHaveTextContent('ready');

    getPracticeSessionReviewMock.mockReturnValueOnce(latest.promise);
    await review.click();
    await expect.element(screen.getByText('Loading review...')).toBeVisible();
    earlier.resolve(ok(examReview()));
    await earlier.promise;
    await settle();
    latest.resolve(ok(examReview()));
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
  });

  it('stays on the answer review when results from an earlier visit arrive', async () => {
    const screen = await openExam();
    const earlier =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockReturnValueOnce(earlier.promise);
    setPracticeSessionQuestionMarkMock.mockResolvedValueOnce(
      errorResult('CONFLICT', 'Practice session already ended', {
        reason: 'practice_session_already_ended',
      }),
    );
    await screen.getByRole('button', { name: 'Mark for review' }).click();
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await screen.rerender(sessionPage('hidden'));
    const results = completedExam();
    await screen.rerender(sessionPage('visible'));
    await screen.getByRole('button', { name: 'Review Answers' }).click();
    const view = screen.getByTestId('active-view');
    await expect.element(view).toHaveTextContent('post-exam-review');

    earlier.resolve(results);
    await earlier.promise;
    await settle();
    await expect.element(view).toHaveTextContent('post-exam-review');
  });
});
