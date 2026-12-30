import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  ApplicationConflictReasons,
  PracticeSessionConflictMessages,
  PracticeSessionConflictReasons,
  UserConflictMessages,
} from '@/src/application/errors';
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
  BROWSER_QUESTION_2_ID,
  BROWSER_QUESTION_3_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  endPracticeSessionMock,
  errorResult,
  finalizeExamAnswersMock,
  getNextQuestionMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  mockExamReviewNavigationSession,
  PracticeSessionPageModelNavigationProbe,
  PracticeSessionPageModelSummaryProbe,
  PracticeSessionPageModelViewProbe,
  saveExamDraftAnswerMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

async function answerLastOutstandingQuestionWithoutNavigator() {
  mockExamReviewNavigationSession();
  getPracticeSessionReviewMock.mockResolvedValueOnce(
    errorResult('INTERNAL_ERROR', 'Navigator unavailable'),
  );
  getNextQuestionMock.mockResolvedValueOnce(
    ok(
      createQuestionResponse({
        questionId: BROWSER_QUESTION_1_ID,
        choices: [CHOICE_1, CHOICE_2],
        session: {
          mode: 'exam',
          index: 0,
          total: 3,
          isMarkedForReview: false,
        },
      }),
    ),
  );
  const screen = await render(<PracticeSessionPageModelViewProbe />);
  await expect.element(screen.getByText('Navigator unavailable')).toBeVisible();
  await screen.getByRole('radio', { name: 'Option A' }).click();
  return screen;
}

function completedExam() {
  const summary = createSummary({ sessionId: BROWSER_SESSION_ID });
  const endedReview = ok({
    ...createReviewResponse({
      mode: 'exam',
      totalCount: 3,
      answeredCount: 3,
      markedCount: 0,
      rows: [
        BROWSER_QUESTION_1_ID,
        BROWSER_QUESTION_2_ID,
        BROWSER_QUESTION_3_ID,
      ].map((questionId, index) =>
        createReviewRow({
          questionId,
          order: index + 1,
          isAnswered: true,
          isCorrect: index < 2,
        }),
      ),
    }),
    endedAt: summary.endedAt,
  });
  return { summary, endedReview };
}

describe('usePracticeSessionPageModel (browser)', () => {
  it('reopens a fully answered exam on Review & Submit without ending it', async () => {
    mockExamReviewNavigationSession();
    getNextQuestionMock.mockResolvedValueOnce(ok(null));

    const screen = await render(<PracticeSessionPageModelViewProbe />);

    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    await expect
      .element(screen.getByRole('button', { name: 'Submit exam' }))
      .toBeEnabled();
    expect(getPracticeSessionReviewMock).toHaveBeenCalledExactlyOnceWith({
      sessionId: BROWSER_SESSION_ID,
    });
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    expect(endPracticeSessionMock).not.toHaveBeenCalled();

    await screen.getByRole('button', { name: /Open question 1/ }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toHaveTextContent(BROWSER_QUESTION_1_ID);
  });

  it('shows the summary if opening a question from review graded the expired exam', async () => {
    mockExamReviewNavigationSession();
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    getNextQuestionMock.mockResolvedValueOnce(ok(null));
    getPracticeSessionSummaryMock.mockResolvedValue(
      ok(createSummary({ sessionId: BROWSER_SESSION_ID })),
    );

    await screen.getByRole('button', { name: /Open question 1/ }).click();

    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    await expect
      .element(screen.getByRole('button', { name: 'Submit exam' }))
      .not.toBeInTheDocument();
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    expect(endPracticeSessionMock).not.toHaveBeenCalled();
  });

  it('shows results if a navigator retry discovers another tab submitted the exam', async () => {
    const screen = await answerLastOutstandingQuestionWithoutNavigator();
    const { summary, endedReview } = completedExam();
    getPracticeSessionReviewMock.mockResolvedValue(endedReview);
    getPracticeSessionSummaryMock.mockResolvedValue(ok(summary));

    await screen.getByRole('button', { name: 'Retry navigator' }).click();

    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    await expect.element(screen.getByRole('radio')).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'Review & Submit' }))
      .not.toBeInTheDocument();
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
    expect(saveExamDraftAnswerMock).not.toHaveBeenCalled();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    expect(endPracticeSessionMock).not.toHaveBeenCalled();
  });

  it('opens review when Next runs out of questions in an active exam', async () => {
    const screen = await answerLastOutstandingQuestionWithoutNavigator();
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    expect(getNextQuestionMock).toHaveBeenLastCalledWith({
      sessionId: BROWSER_SESSION_ID,
      fromIndex: 0,
    });
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it.each(['resume', 'manual'] as const)(
    'shows results when another tab submits before the %s review read',
    async (path) => {
      mockExamReviewNavigationSession();
      const { summary, endedReview } = completedExam();
      if (path === 'resume') {
        getNextQuestionMock.mockResolvedValueOnce(ok(null));
        getPracticeSessionReviewMock.mockImplementationOnce(async () => {
          getPracticeSessionSummaryMock.mockResolvedValue(ok(summary));
          getPracticeSessionReviewMock.mockResolvedValue(endedReview);
          return endedReview;
        });
      }
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      if (path === 'manual') {
        await expect
          .element(screen.getByTestId('navigator-load-status'))
          .toHaveTextContent('ready');
        getPracticeSessionReviewMock.mockResolvedValue(endedReview);
        getPracticeSessionSummaryMock.mockResolvedValue(ok(summary));
        await screen.getByRole('button', { name: 'Review & Submit' }).click();
      }
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      await expect
        .element(screen.getByRole('button', { name: 'Submit exam' }))
        .not.toBeInTheDocument();
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
      expect(endPracticeSessionMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['review', 'error'],
    ['review', 'throw'],
    ['a question opened after expiry', 'error'],
    ['a question opened after submission', 'throw'],
    ['a question opened after submission', 'error'],
  ] as const)(
    'offers only a results retry when %s reports completion and the summary fails (%s)',
    async (path, failure) => {
      mockExamReviewNavigationSession();
      const { summary, endedReview } = completedExam();
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await expect
        .element(screen.getByTestId('navigator-load-status'))
        .toHaveTextContent('ready');
      if (path === 'review') {
        // Another tab submits between the draft save and the review read.
        getPracticeSessionReviewMock.mockResolvedValue(endedReview);
      } else {
        await screen.getByRole('button', { name: 'Review & Submit' }).click();
        await expect
          .element(screen.getByRole('button', { name: /Open question 1/ }))
          .toBeVisible();
        getNextQuestionMock.mockResolvedValueOnce(
          path === 'a question opened after expiry'
            ? ok(null)
            : errorResult(
                'CONFLICT',
                PracticeSessionConflictMessages.AlreadyEnded,
                {
                  reason: PracticeSessionConflictReasons.AlreadyEnded,
                },
              ),
        );
      }
      getPracticeSessionSummaryMock.mockResolvedValue(ok(summary));
      if (failure === 'error') {
        getPracticeSessionSummaryMock.mockResolvedValueOnce(
          errorResult('INTERNAL_ERROR', 'Results unavailable'),
        );
      } else {
        getPracticeSessionSummaryMock.mockRejectedValueOnce(
          new Error('Results unavailable'),
        );
      }
      const action = path === 'review' ? 'Review & Submit' : /Open question 1/;
      await screen.getByRole('button', { name: action }).click();
      await expect
        .element(screen.getByText('Results unavailable'))
        .toBeVisible();
      await expect
        .element(
          screen.getByRole('button', {
            name: /^(Submit exam|End session|Review & Submit)$/,
          }),
        )
        .not.toBeInTheDocument();
      await screen.getByRole('button', { name: 'Try again' }).click();
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      expect(getNextQuestionMock).toHaveBeenCalledTimes(
        path === 'review' ? 1 : 2,
      );
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
      expect(endPracticeSessionMock).not.toHaveBeenCalled();
    },
  );

  it('still recovers a fully answered exam when retrying the first question', async () => {
    mockExamReviewNavigationSession();
    getNextQuestionMock
      .mockRejectedValueOnce(new Error('Question unavailable'))
      .mockResolvedValueOnce(ok(null));
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    expect(getNextQuestionMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it('keeps a fully answered tutor session active even when its read has to be retried', async () => {
    getNextQuestionMock.mockResolvedValue(ok(null));
    getPracticeSessionReviewMock
      .mockResolvedValueOnce(
        errorResult('INTERNAL_ERROR', 'Review unavailable'),
      )
      .mockResolvedValue(
        ok(
          createReviewResponse({
            mode: 'tutor',
            totalCount: 1,
            answeredCount: 1,
            markedCount: 0,
            rows: [
              createReviewRow({
                questionId: BROWSER_QUESTION_1_ID,
                order: 1,
                isAnswered: true,
              }),
            ],
          }),
        ),
      );

    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Review unavailable');
    await expect
      .element(screen.getByRole('button', { name: 'End session' }))
      .not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Try again' }).click();

    await expect
      .element(screen.getByText('No more questions found.'))
      .toBeVisible();
    await expect
      .element(screen.getByRole('heading', { name: 'Tutor Session' }))
      .toBeVisible();
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(2);
    expect(endPracticeSessionMock).not.toHaveBeenCalled();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it('lets the learner retry a failed summary re-read without guessing the session mode', async () => {
    mockExamReviewNavigationSession();
    getPracticeSessionSummaryMock
      .mockResolvedValueOnce(
        errorResult('CONFLICT', 'Practice session has not ended'),
      )
      .mockRejectedValueOnce(new Error('Summary recovery failed'));
    getNextQuestionMock.mockResolvedValue(ok(null));
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Summary recovery failed');
    await expect
      .element(screen.getByText('Tutor Session'))
      .not.toBeInTheDocument();
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalled();
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(4);
  });

  it('stops before reading review if the summary re-read returns an email conflict', async () => {
    getPracticeSessionSummaryMock
      .mockResolvedValueOnce(
        errorResult('CONFLICT', 'Practice session has not ended'),
      )
      .mockResolvedValueOnce(
        errorResult(
          'CONFLICT',
          UserConflictMessages.EmailOwnedByAnotherIdentity,
          {
            reason: ApplicationConflictReasons.UserEmailOwnedByAnotherIdentity,
          },
        ),
      );
    getNextQuestionMock.mockResolvedValue(ok(null));
    const screen = await render(<PracticeSessionPageModelSummaryProbe />);
    await expect
      .element(screen.getByTestId('error-message'))
      .toHaveTextContent(UserConflictMessages.EmailOwnedByAnotherIdentity);
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'])(
    'ignores a late review %s after a newer question is ready',
    async (outcome) => {
      mockExamReviewNavigationSession();
      getNextQuestionMock.mockResolvedValueOnce(ok(null));
      const review =
        createDeferred<
          Awaited<ReturnType<typeof getPracticeSessionReviewMock>>
        >();
      getPracticeSessionReviewMock.mockReturnValueOnce(review.promise);
      const screen = await render(<PracticeSessionPageModelNavigationProbe />);
      await expect
        .poll(() => getPracticeSessionReviewMock.mock.calls.length)
        .toBe(1);

      await screen.getByRole('button', { name: 'navigate-question-1' }).click();
      await expect
        .element(screen.getByTestId('question-id'))
        .toHaveTextContent(BROWSER_QUESTION_1_ID);
      if (outcome === 'failure') {
        review.reject(new Error('Stale review failure'));
      } else {
        review.resolve(
          ok(
            createReviewResponse({
              mode: 'exam',
              totalCount: 1,
              answeredCount: 1,
              markedCount: 0,
              rows: [
                createReviewRow({
                  questionId: BROWSER_QUESTION_1_ID,
                  order: 1,
                  isAnswered: true,
                }),
              ],
            }),
          ),
        );
      }
      await screen.getByRole('button', { name: 'select-choice-1' }).click();
      await expect
        .element(screen.getByTestId('selected-choice-id'))
        .toHaveTextContent(BROWSER_CHOICE_1_ID);
      await expect
        .element(screen.getByTestId('active-view'))
        .toHaveTextContent('question');
      await expect
        .element(screen.getByTestId('load-status'))
        .toHaveTextContent('ready');
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    },
  );

  it('does not label an unknown session as tutor during the initial read', async () => {
    const summary =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockReturnValueOnce(summary.promise);
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    await expect
      .element(screen.getByText('Tutor Session'))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'End session' }))
      .not.toBeInTheDocument();
    await screen.unmount();
    summary.resolve(ok(createSummary({ sessionId: BROWSER_SESSION_ID })));
  });

  it('retries the live choice after leaving a failed read through Review & Submit', async () => {
    // The other questions have answers. With no navigator, Next asks for
    // the first unanswered item and finds none after saving question 1.
    const screen = await answerLastOutstandingQuestionWithoutNavigator();
    getPracticeSessionSummaryMock.mockRejectedValueOnce(
      new Error('Summary unavailable'),
    );
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.element(screen.getByText('Summary unavailable')).toBeVisible();

    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await screen.getByRole('button', { name: /Open question 1/ }).click();
    await screen.getByRole('radio', { name: 'Option B' }).click();
    saveExamDraftAnswerMock.mockRejectedValueOnce(
      new Error('Save unavailable'),
    );
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.element(screen.getByText('Save unavailable')).toBeVisible();
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(2);
    await screen.getByRole('button', { name: 'Try again' }).click();

    await expect.poll(() => saveExamDraftAnswerMock.mock.calls.length).toBe(3);
    expect(saveExamDraftAnswerMock).toHaveBeenLastCalledWith({
      sessionId: BROWSER_SESSION_ID,
      questionId: BROWSER_QUESTION_1_ID,
      selectedChoiceId: BROWSER_CHOICE_2_ID,
      cumulativeMs: expect.any(Number),
    });
    await expect
      .element(screen.getByTestId('question-id'))
      .toHaveTextContent(BROWSER_QUESTION_1_ID);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
  });
});
