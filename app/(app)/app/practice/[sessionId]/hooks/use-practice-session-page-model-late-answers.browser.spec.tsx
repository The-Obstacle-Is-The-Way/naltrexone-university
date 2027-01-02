import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { advanceClockTo } from '@/tests/test-helpers/advance-clock-to';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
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
  errorResult,
  examSubmissionRouteMock,
  finalizeExamAnswersMock,
  getCompletedSessionQuestionsWithFeedbackMock,
  getPracticeSessionSummaryMock,
  getSessionQuestionMock,
  mockActiveTimedExam,
  PracticeSessionPageModelViewProbe,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

// A faked clock runs on while a click waits, so leave time for the clicks.
const DEADLINE_AT = '2026-05-22T12:00:05.000Z';
const finishedExam = ok(createSummary({ sessionId: BROWSER_SESSION_ID }));
const alreadyEnded = errorResult('CONFLICT', 'Practice session already ended', {
  reason: 'practice_session_already_ended',
});

/** Runs out of time while the submission and an earlier request are unanswered. */
async function runOutDuring(action: 'save' | 'question' | 'mark') {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
  mockActiveTimedExam(DEADLINE_AT, [
    BROWSER_QUESTION_1_ID,
    BROWSER_QUESTION_2_ID,
  ]);
  const submission =
    createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
  finalizeExamAnswersMock.mockReturnValue(submission.promise);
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
  await advanceClockTo(DEADLINE_AT);
  expect(examSubmissionRouteMock).toHaveBeenCalledTimes(1);

  const results = screen.getByRole('heading', { name: 'Session Summary' });
  return { screen, submission, results, save, question, mark };
}

/** What the server answers to an earlier request once the exam is over. */
function refuse({
  save,
  question,
  mark,
}: Pick<
  Awaited<ReturnType<typeof runOutDuring>>,
  'save' | 'question' | 'mark'
>) {
  save.resolve(alreadyEnded);
  question.resolve(ok({ stage: 'over', mode: 'exam' }));
  mark.resolve(alreadyEnded);
}

// The submission at zero does not wait for the page's other requests (BUG-412),
// so they can be answered after it, and refused before it is answered.
describe('an answer that comes after the results of an exam', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['save', 'question', 'mark'] as const)(
    'does not read the results again when a %s finds the exam over',
    async (action) => {
      const { screen, submission, results, ...pending } =
        await runOutDuring(action);
      submission.resolve(finishedExam);
      await expect.element(results).toBeVisible();

      refuse(pending);
      await advanceClockTo('2026-05-22T12:00:11.000Z');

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
      const { submission, results, save, mark } = await runOutDuring(action);
      submission.resolve(finishedExam);
      await expect.element(results).toBeVisible();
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
      await advanceClockTo('2026-05-22T12:00:11.000Z');

      await expect.element(results).toBeVisible();
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(questionReads);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe('a refusal that comes before the results of an exam', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The page then reads the results itself, as if another tab ended the exam. */
  async function refuseFirst(action: 'save' | 'question' | 'mark') {
    const read =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockReturnValue(read.promise);
    const { screen, submission, results, ...pending } =
      await runOutDuring(action);
    refuse(pending);
    await vi.advanceTimersByTimeAsync(0);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
    return { screen, submission, results, read };
  }

  it.each(['save', 'question', 'mark'] as const)(
    'shows the results the submission brings when it refuses a %s and the page cannot read them',
    async (action) => {
      const { screen, submission, results } = await refuseFirst(action);

      submission.resolve(finishedExam);
      await expect.element(results).toBeVisible();

      // The page's own read gives up after 10 seconds.
      await advanceClockTo('2026-05-22T12:00:16.000Z');
      await expect.element(results).toBeVisible();
      await expect
        .element(screen.getByRole('button', { name: 'Review Answers' }))
        .toBeVisible();
    },
  );

  it('replaces the error of a failed read with the results', async () => {
    const { screen, submission, results, read } = await refuseFirst('save');

    read.resolve(errorResult('INTERNAL_ERROR', 'Results unavailable'));
    await expect.element(screen.getByText('Results unavailable')).toBeVisible();

    submission.resolve(finishedExam);
    await expect.element(results).toBeVisible();
    await expect
      .element(screen.getByText('Results unavailable'))
      .not.toBeInTheDocument();
  });

  it('leaves a learner where they are when the same results come again', async () => {
    const { screen, submission, results, read } = await refuseFirst('save');
    getCompletedSessionQuestionsWithFeedbackMock.mockResolvedValue(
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
    read.resolve(finishedExam);
    await expect.element(results).toBeVisible();
    await screen.getByRole('button', { name: 'Review Answers' }).click();
    const viewSummary = screen
      .getByRole('button', { name: 'View Summary' })
      .first();
    await expect.element(viewSummary).toBeVisible();

    submission.resolve(finishedExam);
    await vi.advanceTimersByTimeAsync(0);

    // Still in the review, so this button is there to press.
    await viewSummary.click();
    await expect.element(results).toBeVisible();
  });
});
