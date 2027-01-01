import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import * as reportClientError from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import { installReportClientErrorMocks } from '@/tests/test-helpers/report-client-error-mocks';
import {
  QUESTION_PAGE_CHOICE_1_ID,
  QUESTION_PAGE_QUESTION_1_ID,
} from './question-page-model.browser.fixtures';
import { useQuestionPageBookmarks } from './use-question-page-bookmarks';

vi.mock('@/src/adapters/controllers/bookmark-actions', { spy: true });
vi.mock('@/lib/report-client-error', { spy: true });

const getBookmarkStatus = vi.mocked(bookmarkActions.getBookmarkStatus);
const setBookmark = vi.mocked(bookmarkActions.setBookmark);

installReportClientErrorMocks(reportClientError);

function createQuestion(): GetQuestionBySlugOutput {
  return {
    questionId: QUESTION_PAGE_QUESTION_1_ID,
    slug: 'q-1',
    stemMd: 'Stem',
    difficulty: 'easy',
    availability: 'available',
    superseded: false,
    answerKeyChanged: false,
    review: { attemptId: null },
    choices: [
      { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
    ],
  };
}

const defaultQuestion = createQuestion();

function Probe({
  question = defaultQuestion,
  mode = 'review',
}: {
  question?: GetQuestionBySlugOutput | null;
  mode?: 'review' | null;
}) {
  const output = useQuestionPageBookmarks({
    mode,
    question,
    isMounted: () => true,
  });

  return (
    <>
      <div data-testid="bookmark-status">{output.bookmarkStatus}</div>
      <div data-testid="is-bookmark-hydrated">
        {output.isBookmarkHydrated ? 'true' : 'false'}
      </div>
      <div data-testid="is-bookmarked">
        {output.isBookmarked ? 'true' : 'false'}
      </div>
      <button
        type="button"
        data-testid="trigger-toggle-bookmark"
        onClick={() => void output.onToggleBookmark()}
      >
        Trigger toggle bookmark
      </button>
    </>
  );
}

describe('useQuestionPageBookmarks (browser)', () => {
  beforeEach(() => {
    getBookmarkStatus.mockResolvedValue(ok({ bookmarked: false }));
    setBookmark.mockResolvedValue(ok({ bookmarked: true }));
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('loads bookmark state for the current review question', async () => {
    getBookmarkStatus.mockResolvedValue(ok({ bookmarked: true }));

    const screen = await render(<Probe />);

    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');
    expect(getBookmarkStatus).toHaveBeenCalledWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
    });
  });

  it('toggles bookmark state for the current review question', async () => {
    setBookmark.mockResolvedValue(ok({ bookmarked: true }));

    const screen = await render(<Probe />);

    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('false');

    await screen.getByTestId('trigger-toggle-bookmark').click();

    await expect.poll(() => setBookmark.mock.calls.length).toBe(1);
    expect(setBookmark).toHaveBeenCalledWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
      bookmarked: true,
      idempotencyKey: expect.any(String),
    });
    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');
  });

  it('starts only one bookmark request when the toggle is invoked twice while pending', async () => {
    const deferred = createDeferred<ActionResult<{ bookmarked: boolean }>>();
    setBookmark.mockReturnValue(deferred.promise);
    const screen = await render(<Probe />);

    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');
    await screen.getByTestId('trigger-toggle-bookmark').click();
    await screen.getByTestId('trigger-toggle-bookmark').click();
    await expect.poll(() => setBookmark.mock.calls.length).toBeGreaterThan(0);

    deferred.resolve(ok({ bookmarked: true }));
    await deferred.promise;

    expect(setBookmark).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');
  });

  it('sends bookmarked=false when removing a hydrated bookmarked review question', async () => {
    getBookmarkStatus.mockResolvedValue(ok({ bookmarked: true }));
    setBookmark.mockResolvedValue(ok({ bookmarked: false }));

    const screen = await render(<Probe />);

    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');

    await screen.getByTestId('trigger-toggle-bookmark').click();

    await expect.poll(() => setBookmark.mock.calls.length).toBe(1);
    expect(setBookmark).toHaveBeenCalledWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
      bookmarked: false,
      idempotencyKey: expect.any(String),
    });
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('false');
  });
});
