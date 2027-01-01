import { Activity } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import * as reportClientError from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import type { GetPracticeSessionReviewOutput } from '@/src/application/use-cases/get-practice-session-review';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import { installReportClientErrorMocks } from '@/tests/test-helpers/report-client-error-mocks';
import { useHistorySessions } from './use-history-sessions';

const fixtureQ1Id = crypto.randomUUID();
const fixtureSession1Id = crypto.randomUUID();
const fixtureSession2Id = crypto.randomUUID();
vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });
vi.mock('@/lib/report-client-error', { spy: true });

const getPracticeSessionReview = vi.mocked(
  practiceActions.getPracticeSessionReview,
);
const reportClientErrorSpy = vi.mocked(reportClientError.reportClientError);

installReportClientErrorMocks(reportClientError);

function makeReviewOutput(sessionId: string): GetPracticeSessionReviewOutput {
  return {
    sessionId,
    mode: 'exam',
    totalCount: 1,
    answeredCount: 1,
    scoredUnansweredCount: 0,
    markedCount: 0,
    rows: [
      {
        questionId: fixtureQ1Id,
        slug: 'q-1',
        order: 1,
        isAvailable: true,
        availability: 'available',
        stemMd: `Stem for ${sessionId}`,
        difficulty: 'easy',
        isAnswered: true,
        isCorrect: false,
        isOmitted: false,
        markedForReview: false,
        answerKeyChanged: false,
      },
    ],
  };
}

function Probe() {
  const output = useHistorySessions();

  const errorMessage =
    output.reviewLoadState.status === 'error'
      ? output.reviewLoadState.message
      : '';

  return (
    <>
      <div data-testid="session-id">{output.selectedSessionId ?? ''}</div>
      <div data-testid="load-status">{output.reviewLoadState.status}</div>
      <div data-testid="review-session-id">
        {output.selectedReview?.sessionId ?? ''}
      </div>
      <div data-testid="error-message">{errorMessage}</div>
      <button
        type="button"
        data-testid="open-s1"
        onClick={() => void output.onOpenSession(fixtureSession1Id)}
      >
        Open s1
      </button>
      <button
        type="button"
        data-testid="open-s2"
        onClick={() => void output.onOpenSession(fixtureSession2Id)}
      >
        Open s2
      </button>
    </>
  );
}

describe('useHistorySessions (browser)', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it.each(['arrives', 'fails'])(
    'settles a breakdown whose read %s while the page is hidden',
    async (outcome) => {
      const read =
        createDeferred<ActionResult<GetPracticeSessionReviewOutput>>();
      getPracticeSessionReview.mockReturnValueOnce(read.promise);
      // Next keeps recently visited routes mounted inside a hidden Activity.
      const page = (mode: 'visible' | 'hidden') => (
        <Activity mode={mode}>
          <Probe />
        </Activity>
      );
      const screen = await render(page('visible'));
      await screen.getByTestId('open-s1').click();
      await screen.rerender(page('hidden'));
      if (outcome === 'arrives')
        read.resolve(ok(makeReviewOutput(fixtureSession1Id)));
      else read.reject(new Error('Offline'));
      await read.promise.catch(() => undefined);
      // Let the page finish with the reply before it is shown again.
      await new Promise((resolve) => setTimeout(resolve));
      await screen.rerender(page('visible'));

      await expect
        .element(screen.getByTestId('load-status'))
        .toMatchTextContent(outcome === 'arrives' ? 'ready' : 'error');
    },
  );

  it('opens a session and transitions to ready on success', async () => {
    getPracticeSessionReview.mockResolvedValue(
      ok(makeReviewOutput(fixtureSession1Id)),
    );

    const screen = await render(<Probe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('idle');

    await screen.getByTestId('open-s1').click();

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('session-id'))
      .toMatchTextContent(fixtureSession1Id);
    await expect
      .element(screen.getByTestId('review-session-id'))
      .toMatchTextContent(fixtureSession1Id);
  });

  it('toggles the same session off on second click', async () => {
    getPracticeSessionReview.mockResolvedValue(
      ok(makeReviewOutput(fixtureSession1Id)),
    );

    const screen = await render(<Probe />);

    await screen.getByTestId('open-s1').click();
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');

    // Click again to toggle off
    await screen.getByTestId('open-s1').click();
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('session-id'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('review-session-id'))
      .toMatchTextContent(/^$/);
  });

  it('transitions to error state when the action result is not ok', async () => {
    const errorResult: ActionResult<GetPracticeSessionReviewOutput> = {
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Review load failed' },
    };
    getPracticeSessionReview.mockResolvedValue(errorResult);

    const screen = await render(<Probe />);

    await screen.getByTestId('open-s1').click();

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent('Review load failed');
    expect(reportClientErrorSpy).toHaveBeenCalledWith(errorResult.error, {
      component: 'UseHistorySessions',
      action: 'openSession',
    });
  });

  it('transitions to error state when the controller throws', async () => {
    const error = new Error('Network failure');
    getPracticeSessionReview.mockRejectedValue(error);

    const screen = await render(<Probe />);

    await screen.getByTestId('open-s1').click();

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent('Network failure');
    expect(reportClientErrorSpy).toHaveBeenCalledWith(error, {
      component: 'UseHistorySessions',
      action: 'openSession',
    });
  });

  it('discards stale response when same session is closed and reopened', async () => {
    const deferredA =
      createDeferred<ActionResult<GetPracticeSessionReviewOutput>>();
    const deferredB =
      createDeferred<ActionResult<GetPracticeSessionReviewOutput>>();

    getPracticeSessionReview
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise);

    const screen = await render(<Probe />);

    // Open s1 (request A starts loading)
    await screen.getByTestId('open-s1').click();
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('loading');

    // Close s1 (toggle off)
    await screen.getByTestId('open-s1').click();
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('idle');

    // Reopen s1 (request B starts loading)
    await screen.getByTestId('open-s1').click();
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('loading');

    // Resolve B first with success
    deferredB.resolve(ok(makeReviewOutput(fixtureSession1Id)));
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('review-session-id'))
      .toMatchTextContent(fixtureSession1Id);

    // Now resolve A with an error — should be discarded, not overwrite success
    deferredA.reject(new Error('Stale network error'));
    await expect(deferredA.promise).rejects.toThrow('Stale network error');

    // State should remain ready (not overwritten by stale error)
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('review-session-id'))
      .toMatchTextContent(fixtureSession1Id);
  });

  it('discards stale response when a different session is opened mid-flight', async () => {
    const deferred1 =
      createDeferred<ActionResult<GetPracticeSessionReviewOutput>>();
    const deferred2 =
      createDeferred<ActionResult<GetPracticeSessionReviewOutput>>();

    getPracticeSessionReview
      .mockReturnValueOnce(deferred1.promise)
      .mockReturnValueOnce(deferred2.promise);

    const screen = await render(<Probe />);

    // Open s1 (starts loading)
    await screen.getByTestId('open-s1').click();
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('loading');

    // Open s2 before s1 resolves (race condition)
    await screen.getByTestId('open-s2').click();
    await expect
      .element(screen.getByTestId('session-id'))
      .toMatchTextContent(fixtureSession2Id);

    // Resolve s1 (stale — should be discarded)
    deferred1.resolve(ok(makeReviewOutput(fixtureSession1Id)));

    // Resolve s2
    deferred2.resolve(ok(makeReviewOutput(fixtureSession2Id)));

    // Should show s2's review, not s1's
    await expect
      .element(screen.getByTestId('review-session-id'))
      .toMatchTextContent(fixtureSession2Id);
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
  });
});
