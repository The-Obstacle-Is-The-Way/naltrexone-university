import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import { sessionQuestionResult } from '../session-question-test-helpers';
import { createReviewResponse } from './practice-session-page-model.browser.fixtures';

import {
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  PracticeSessionPageModelBookmarkPendingProbe,
  PracticeSessionPageModelBookmarkProbe,
  PracticeSessionPageModelMarkForReviewProbe,
  setBookmarkMock,
  setPracticeSessionQuestionMarkMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

describe('usePracticeSessionPageModel (browser)', () => {
  it('emits bookmark feedback for repeated identical success messages', async () => {
    getSessionQuestionMock.mockResolvedValue(
      sessionQuestionResult({
        questionId: BROWSER_QUESTION_1_ID,
        slug: 'question-1',
        stemMd: 'Question 1',
        difficulty: 'easy',
        choices: [CHOICE_1],
        superseded: false,
        answerKeyChanged: false,
        session: {
          sessionId: BROWSER_SESSION_ID,
          mode: 'tutor',

          deadlineAt: null,

          remainingMs: null,

          index: 0,
          total: 10,
          isMarkedForReview: false,
        },
      }),
    );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'tutor',
        totalCount: 10,
        answeredCount: 0,
        markedCount: 0,
      }),
    );
    setBookmarkMock.mockResolvedValue(ok({ bookmarked: true }));

    const screen = await render(<PracticeSessionPageModelBookmarkProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');

    await screen.getByRole('button', { name: 'toggle-bookmark' }).click();
    await expect
      .element(screen.getByTestId('bookmark-feedback-count'))
      .toMatchTextContent('1');

    await screen.getByRole('button', { name: 'toggle-bookmark' }).click();
    await expect
      .element(screen.getByTestId('bookmark-feedback-count'))
      .toMatchTextContent('2');
  });

  it('does not set transition pending state when toggling bookmarks', async () => {
    const deferred = createDeferred<ActionResult<{ bookmarked: boolean }>>();

    getSessionQuestionMock.mockResolvedValue(
      sessionQuestionResult({
        questionId: BROWSER_QUESTION_1_ID,
        slug: 'question-1',
        stemMd: 'Question 1',
        difficulty: 'easy',
        choices: [CHOICE_1],
        superseded: false,
        answerKeyChanged: false,
        session: {
          sessionId: BROWSER_SESSION_ID,
          mode: 'tutor',

          deadlineAt: null,

          remainingMs: null,

          index: 0,
          total: 10,
          isMarkedForReview: false,
        },
      }),
    );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'tutor',
        totalCount: 10,
        answeredCount: 0,
        markedCount: 0,
      }),
    );
    setBookmarkMock.mockImplementation(async () => deferred.promise);

    const screen = await render(
      <PracticeSessionPageModelBookmarkPendingProbe />,
    );

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('is-pending'))
      .toMatchTextContent('false');

    await screen.getByRole('button', { name: 'toggle-bookmark' }).click();
    await expect
      .element(screen.getByTestId('is-pending'))
      .toMatchTextContent('false');

    deferred.resolve(ok({ bookmarked: true }));
    await deferred.promise;
  });

  it('does not update mark-for-review UI state for the wrong question when navigating during the mark request', async () => {
    const deferred =
      createDeferred<
        ActionResult<{ questionId: string; markedForReview: boolean }>
      >();

    getSessionQuestionMock
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_1_ID,
          slug: 'question-1',
          stemMd: 'Question 1',
          difficulty: 'easy',
          choices: [CHOICE_1],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'exam',

            deadlineAt: '2099-05-22T12:02:24.000Z',

            remainingMs: 72_000,

            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_2_ID,
          slug: 'question-2',
          stemMd: 'Question 2',
          difficulty: 'easy',
          choices: [CHOICE_1],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'exam',

            deadlineAt: '2099-05-22T12:02:24.000Z',

            remainingMs: 72_000,

            index: 1,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 2,
        answeredCount: 0,
        markedCount: 0,
      }),
    );
    setPracticeSessionQuestionMarkMock.mockImplementation(
      async () => deferred.promise,
    );

    const screen = await render(<PracticeSessionPageModelMarkForReviewProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await expect
      .element(screen.getByTestId('marked-for-review'))
      .toMatchTextContent('false');

    await screen
      .getByRole('button', { name: 'toggle-mark-for-review' })
      .click();
    await expect
      .poll(() => setPracticeSessionQuestionMarkMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('is-marking'))
      .toMatchTextContent('true');
    await screen.getByRole('button', { name: 'next-question' }).click();

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
    await expect
      .element(screen.getByTestId('marked-for-review'))
      .toMatchTextContent('false');

    deferred.resolve(
      ok({ questionId: BROWSER_QUESTION_1_ID, markedForReview: true }),
    );

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
    await expect
      .element(screen.getByTestId('is-marking'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('marked-for-review'))
      .toMatchTextContent('false');
  });

  it('does not show an error on the wrong question when a mark-for-review request fails after navigating away', async () => {
    const deferred =
      createDeferred<
        ActionResult<{ questionId: string; markedForReview: boolean }>
      >();

    getSessionQuestionMock
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_1_ID,
          slug: 'question-1',
          stemMd: 'Question 1',
          difficulty: 'easy',
          choices: [CHOICE_1],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'exam',

            deadlineAt: '2099-05-22T12:02:24.000Z',

            remainingMs: 72_000,

            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_2_ID,
          slug: 'question-2',
          stemMd: 'Question 2',
          difficulty: 'easy',
          choices: [CHOICE_1],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'exam',

            deadlineAt: '2099-05-22T12:02:24.000Z',

            remainingMs: 72_000,

            index: 1,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 2,
        answeredCount: 0,
        markedCount: 0,
      }),
    );
    setPracticeSessionQuestionMarkMock.mockImplementation(
      async () => deferred.promise,
    );

    const screen = await render(<PracticeSessionPageModelMarkForReviewProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);

    await screen
      .getByRole('button', { name: 'toggle-mark-for-review' })
      .click();
    await expect
      .poll(() => setPracticeSessionQuestionMarkMock.mock.calls.length)
      .toBe(1);

    await screen.getByRole('button', { name: 'next-question' }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);

    deferred.reject(new Error('Network timeout'));

    await expect
      .element(screen.getByTestId('is-marking'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
  });
});
