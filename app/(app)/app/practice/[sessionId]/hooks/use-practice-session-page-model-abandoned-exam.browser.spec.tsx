import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import {
  BROWSER_QUESTION_1_ID,
  CHOICE_1,
  CHOICE_2,
  errorResult,
  finalizeExamAnswersMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getPracticeSessionTimingMock,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  mockCompletedTutorSession,
  PracticeSessionPageModelViewProbe,
  renderExamPageModel,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

const DEADLINE_AT = '2026-05-22T12:00:10.000Z';
const MINUTE_MS = 60_000;
const MISSING_SESSION = 'Practice session not found';

setupPracticeSessionPageModelBrowserSpec();

function mockExam() {
  const remainingMs = () => Math.max(0, Date.parse(DEADLINE_AT) - Date.now());
  getPracticeSessionTimingMock.mockImplementation(async () =>
    ok({ deadlineAt: DEADLINE_AT, remainingMs: remainingMs() }),
  );
  getSessionQuestionMock.mockResolvedValue(
    ok(
      createQuestionResponse({
        questionId: BROWSER_QUESTION_1_ID,
        choices: [CHOICE_1, CHOICE_2],
        session: {
          mode: 'exam',
          deadlineAt: DEADLINE_AT,
          remainingMs: remainingMs(),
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

// Next keeps a page the learner leaves mounted inside a hidden Activity.
function sessionPage(mode: 'visible' | 'hidden') {
  return (
    <Activity mode={mode}>
      <PracticeSessionPageModelViewProbe />
    </Activity>
  );
}

async function renderExam() {
  mockExam();
  const screen = await render(sessionPage('visible'));
  await expect.element(screen.getByRole('timer')).toBeVisible();
  return screen;
}

/** Abandoning an exam deletes its session, so the server finds nothing. */
function abandonInAnotherTab() {
  const missing = errorResult('NOT_FOUND', MISSING_SESSION);
  getPracticeSessionTimingMock.mockReset().mockResolvedValue(missing);
  getSessionQuestionMock.mockReset().mockResolvedValue(missing);
  getPracticeSessionReviewMock.mockReset().mockResolvedValue(missing);
  getPracticeSessionSummaryMock.mockReset().mockResolvedValue(missing);
  finalizeExamAnswersMock.mockReset().mockResolvedValue(missing);
}

async function expectClosed(
  screen: Awaited<ReturnType<typeof renderExam>>,
): Promise<void> {
  await expect.element(screen.getByText(MISSING_SESSION)).toBeVisible();
  await expect.element(screen.getByRole('timer')).not.toBeInTheDocument();
  await expect
    .element(screen.getByText('Time is up. Submitting your exam.'))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole('button', { name: 'Review & Submit' }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole('link', { name: 'Return to dashboard' }))
    .toBeVisible();
}

describe('an exam abandoned in another tab (BUG-405)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('closes after one refused submission at zero', async () => {
    const screen = await renderExam();
    abandonInAnotherTab();

    await vi.advanceTimersByTimeAsync(10_000);

    await expectClosed(screen);
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
  });

  it('closes before zero when the learner returns to the tab', async () => {
    const screen = await renderExam();
    await screen.getByRole('radio', { name: 'Option A' }).click();
    abandonInAnotherTab();

    window.dispatchEvent(new Event('focus'));

    await expectClosed(screen);
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
  });

  it('closes after one refused submission when the learner returns after zero', async () => {
    const screen = await renderExam();
    abandonInAnotherTab();
    // The computer slept past zero, so no tick has submitted the exam yet.
    const beforeSleep = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(beforeSleep + MINUTE_MS);

    window.dispatchEvent(new Event('focus'));

    await expectClosed(screen);
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  });

  it('closes a review that had failed to load', async () => {
    const screen = await renderExam();
    getPracticeSessionReviewMock.mockResolvedValue(
      errorResult('INTERNAL_ERROR', 'Review failed'),
    );
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect.element(screen.getByText('Review failed')).toBeVisible();
    abandonInAnotherTab();

    window.dispatchEvent(new Event('focus'));

    await expectClosed(screen);
  });

  it('answers Try again', async () => {
    const screen = await renderExam();
    abandonInAnotherTab();
    await vi.advanceTimersByTimeAsync(10_000);
    await expectClosed(screen);

    await screen.getByRole('button', { name: 'Try again' }).click();

    await expectClosed(screen);
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  });

  it.each(['away', 'back'])(
    'stays closed when a submission it sent is refused once the learner is %s',
    async (learner) => {
      const screen = await renderExam();
      abandonInAnotherTab();
      const missing = errorResult('NOT_FOUND', MISSING_SESSION);
      const clock =
        createDeferred<
          Awaited<ReturnType<typeof getPracticeSessionTimingMock>>
        >();
      const submission =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      getPracticeSessionTimingMock.mockReturnValueOnce(clock.promise);
      finalizeExamAnswersMock.mockReturnValueOnce(submission.promise);
      // A clock read just before zero, so the page closes while it submits.
      await vi.advanceTimersByTimeAsync(9_500);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(500);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      clock.resolve(missing);
      await expectClosed(screen);

      await screen.rerender(sessionPage('hidden'));
      if (learner === 'away') submission.resolve(missing);
      await vi.advanceTimersByTimeAsync(0);
      await screen.rerender(sessionPage('visible'));
      await expectClosed(screen);
      submission.resolve(missing);
      await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

      await expectClosed(screen);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );

  it('leaves the next session alone when the answer comes late', async () => {
    mockExam();
    const page = await renderExamPageModel();
    const late =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionTimingMock>>
      >();
    getPracticeSessionTimingMock.mockReturnValueOnce(late.promise);
    window.dispatchEvent(new Event('focus'));
    const next = mockCompletedTutorSession();
    await page.rerender({ sessionId: next.sessionId });
    await expect.poll(() => page.result.current.summary).toEqual(next);

    late.resolve(errorResult('NOT_FOUND', MISSING_SESSION));
    await vi.advanceTimersByTimeAsync(0);
    await page.rerender({ sessionId: next.sessionId });

    expect(page.result.current.loadState).toEqual({ status: 'ready' });
    expect(page.result.current.summary).toEqual(next);
  });
});
