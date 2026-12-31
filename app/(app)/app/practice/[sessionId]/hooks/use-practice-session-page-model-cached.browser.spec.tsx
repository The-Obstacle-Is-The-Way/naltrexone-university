import { Activity } from 'react';
import { describe, expect, it } from 'vitest';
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
  BROWSER_QUESTION_1_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  finalizeExamAnswersMock,
  getCompletedSessionQuestionsWithFeedbackMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getPracticeSessionTimingMock,
  getSessionQuestionMock,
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

function examReview(isAnswered = false) {
  return createReviewResponse({
    mode: 'exam',
    totalCount: 1,
    answeredCount: isAnswered ? 1 : 0,
    markedCount: 0,
    rows: [
      createReviewRow({
        questionId: BROWSER_QUESTION_1_ID,
        order: 1,
        isAnswered,
      }),
    ],
  });
}

function startExam() {
  const item = ok(
    createQuestionResponse({
      questionId: BROWSER_QUESTION_1_ID,
      choices: [CHOICE_1, CHOICE_2],
      session: { mode: 'exam', total: 1, index: 0, isMarkedForReview: false },
    }),
  );
  getSessionQuestionMock.mockResolvedValue(item);
  mockBookmarksAndReview(examReview());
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
}

describe('returning to a cached session', () => {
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
      // Let the page finish with the reply before it is shown again.
      await new Promise((resolve) => setTimeout(resolve));

      await screen.rerender(sessionPage('visible'));
      await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
      await expect.element(button).toBeEnabled();
    },
  );

  it('keeps a failed draft save from an earlier visit off the reopened question', async () => {
    startExam();
    const save =
      createDeferred<Awaited<ReturnType<typeof saveExamDraftAnswerMock>>>();
    saveExamDraftAnswerMock.mockReturnValueOnce(save.promise);
    const screen = await render(sessionPage('visible'));
    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect.poll(() => saveExamDraftAnswerMock.mock.calls.length).toBe(1);
    await screen.rerender(sessionPage('hidden'));
    await screen.rerender(sessionPage('visible'));
    save.reject(new Error('Previous save failed'));
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    await expect
      .element(screen.getByRole('button', { name: 'Review & Submit' }))
      .toBeEnabled();
    await expect
      .element(screen.getByText('Previous save failed'))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByTestId('active-view'))
      .toHaveTextContent('question');
  });
});
