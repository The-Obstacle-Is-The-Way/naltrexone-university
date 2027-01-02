import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { advanceClockTo } from '@/tests/test-helpers/advance-clock-to';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import {
  errorResult,
  finalizeExamAnswersMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getPracticeSessionTimingMock,
  getSessionQuestionMock,
  missingSession,
  mockActiveTimedExam,
  mockCompletedTutorSession,
  PracticeSessionPageModelViewProbe,
  renderExamPageModel,
  saveExamDraftAnswerMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

const DEADLINE_AT = '2026-05-22T12:00:10.000Z';
const MINUTE_MS = 60_000;

setupPracticeSessionPageModelBrowserSpec();

// Next keeps a page the learner leaves mounted inside a hidden Activity.
function sessionPage(mode: 'visible' | 'hidden') {
  return (
    <Activity mode={mode}>
      <PracticeSessionPageModelViewProbe />
    </Activity>
  );
}

async function renderExam() {
  mockActiveTimedExam(DEADLINE_AT);
  const screen = await render(sessionPage('visible'));
  await expect.element(screen.getByRole('timer')).toBeVisible();
  return screen;
}

/** Abandoning an exam deletes its session, so the server finds nothing. */
function abandonInAnotherTab() {
  getPracticeSessionTimingMock.mockReset().mockResolvedValue(missingSession);
  getSessionQuestionMock.mockReset().mockResolvedValue(missingSession);
  getPracticeSessionReviewMock.mockReset().mockResolvedValue(missingSession);
  getPracticeSessionSummaryMock.mockReset().mockResolvedValue(missingSession);
  finalizeExamAnswersMock.mockReset().mockResolvedValue(missingSession);
}

async function expectClosed(
  screen: Awaited<ReturnType<typeof renderExam>>,
): Promise<void> {
  await expect
    .element(screen.getByText('Practice session not found'))
    .toBeVisible();
  await expect.element(screen.getByRole('timer')).not.toBeInTheDocument();
  await expect
    .element(screen.getByText('Time is up. Submitting your exam.'))
    .not.toBeInTheDocument();
  // No button can help with an exam that is gone.
  await expect.element(screen.getByRole('button')).not.toBeInTheDocument();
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

    await advanceClockTo(DEADLINE_AT);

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
    await vi.advanceTimersByTimeAsync(1_000);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
  });

  it('stays open when the server misses only a question', async () => {
    const screen = await renderExam();
    saveExamDraftAnswerMock.mockResolvedValue(
      errorResult('NOT_FOUND', 'Question not found'),
    );
    const choice = screen.getByRole('radio', { name: 'Option A' });
    await choice.click();

    await screen.getByRole('button', { name: 'Review & Submit' }).click();

    await expect.element(screen.getByText('Question not found')).toBeVisible();
    await expect.element(choice).toBeChecked();
    await expect.element(screen.getByRole('timer')).toBeVisible();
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

  it.each(['away', 'back'])(
    'stays closed when a submission it sent is refused once the learner is %s',
    async (learner) => {
      const screen = await renderExam();
      abandonInAnotherTab();
      const clock =
        createDeferred<
          Awaited<ReturnType<typeof getPracticeSessionTimingMock>>
        >();
      const submission =
        createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
      getPracticeSessionTimingMock.mockReturnValueOnce(clock.promise);
      finalizeExamAnswersMock.mockReturnValueOnce(submission.promise);
      // A clock read just before zero, so the page closes while it submits.
      await advanceClockTo('2026-05-22T12:00:09.500Z');
      window.dispatchEvent(new Event('focus'));
      await advanceClockTo(DEADLINE_AT);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
      clock.resolve(missingSession);
      await expectClosed(screen);

      await screen.rerender(sessionPage('hidden'));
      if (learner === 'away') submission.resolve(missingSession);
      await vi.advanceTimersByTimeAsync(0);
      await screen.rerender(sessionPage('visible'));
      await expectClosed(screen);
      submission.resolve(missingSession);
      await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

      await expectClosed(screen);
      expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    },
  );

  it('leaves the next session alone when the answer comes late', async () => {
    mockActiveTimedExam(DEADLINE_AT);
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

    late.resolve(missingSession);
    await vi.advanceTimersByTimeAsync(0);
    await page.rerender({ sessionId: next.sessionId });

    expect(page.result.current.loadState).toEqual({ status: 'ready' });
    expect(page.result.current.summary).toEqual(next);
  });
});
