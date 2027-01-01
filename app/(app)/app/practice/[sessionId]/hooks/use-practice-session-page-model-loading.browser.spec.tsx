import {
  type ReactNode,
  startTransition,
  use,
  useLayoutEffect,
  useState,
} from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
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
  BROWSER_QUESTION_1_ID,
  BROWSER_SESSION_ID,
  errorResult,
  getPracticeSessionSummaryMock,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  PracticeSessionPageModelViewProbe,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

let runInRouter: (action: Promise<unknown>) => void;

// Next's router waits for a server action inside a transition. Until the reply
// arrives, React shows nothing else that was set in a transition either.
function Router({ children }: { children: ReactNode }) {
  const [action, setAction] = useState<Promise<unknown> | null>(null);
  useLayoutEffect(() => {
    runInRouter = (next) => startTransition(() => setAction(next));
  }, []);
  if (action) use(action);
  return children;
}

function holdNextStageRead() {
  const reply =
    createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
  getSessionQuestionMock.mockImplementationOnce(() => {
    runInRouter(reply.promise);
    return reply.promise;
  });
  return reply;
}

const examQuestion = ok(
  createQuestionResponse({
    questionId: BROWSER_QUESTION_1_ID,
    session: { mode: 'exam', total: 1, index: 0, isMarkedForReview: false },
  }),
);

function openSession() {
  return render(
    <Router>
      <PracticeSessionPageModelViewProbe />
    </Router>,
  );
}

describe('what the session page shows during a read', () => {
  beforeEach(() => {
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 1,
        answeredCount: 0,
        markedCount: 0,
        rows: [
          createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
        ],
      }),
    );
  });

  it('says it is loading while the session opens', async () => {
    const reply = holdNextStageRead();
    const screen = await openSession();
    await expect.element(screen.getByText('Loading question…')).toBeVisible();

    reply.resolve(examQuestion);
    await expect
      .element(screen.getByRole('radio', { name: 'Option A' }))
      .toBeVisible();
  });

  it('replaces the error with loading while Try again runs', async () => {
    getSessionQuestionMock.mockResolvedValueOnce(
      errorResult('INTERNAL_ERROR', 'Could not load'),
    );
    const screen = await openSession();
    await expect.element(screen.getByText('Could not load')).toBeVisible();

    const reply = holdNextStageRead();
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    await expect
      .element(screen.getByText('Could not load'))
      .not.toBeInTheDocument();

    reply.resolve(examQuestion);
    await expect
      .element(screen.getByRole('radio', { name: 'Option A' }))
      .toBeVisible();
  });

  it('says it is loading, not out of questions, while the results of an ended exam load', async () => {
    getSessionQuestionMock.mockResolvedValue(examQuestion);
    const screen = await openSession();
    const results =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockReturnValueOnce(results.promise);
    setPracticeSessionQuestionMarkMock.mockResolvedValueOnce(
      errorResult('CONFLICT', 'Practice session already ended', {
        reason: 'practice_session_already_ended',
      }),
    );
    await screen.getByRole('button', { name: 'Mark for review' }).click();
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    await expect
      .element(screen.getByText('No more questions found.'))
      .not.toBeInTheDocument();

    results.resolve(ok(createSummary({ sessionId: BROWSER_SESSION_ID })));
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
  });
});
