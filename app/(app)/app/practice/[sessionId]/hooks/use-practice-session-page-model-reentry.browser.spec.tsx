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
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getSessionQuestionMock,
  mockCompletedTutorSession,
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
  getSessionQuestionMock.mockResolvedValueOnce(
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
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'exam' }),
    );

    const screen = await render(<PracticeSessionPageModelViewProbe />);

    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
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
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'over', mode: 'exam' }),
    );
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
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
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
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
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
    expect(getSessionQuestionMock).toHaveBeenLastCalledWith({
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
        getSessionQuestionMock.mockResolvedValueOnce(
          ok({ stage: 'all-answered', mode: 'exam' }),
        );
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
        getSessionQuestionMock.mockResolvedValueOnce(
          path === 'a question opened after expiry'
            ? ok({ stage: 'over', mode: 'exam' })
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
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(
        path === 'review' ? 1 : 2,
      );
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
      expect(endPracticeSessionMock).not.toHaveBeenCalled();
    },
  );

  it('still recovers a fully answered exam when retrying the first question', async () => {
    mockExamReviewNavigationSession();
    getSessionQuestionMock
      .mockRejectedValueOnce(new Error('Question unavailable'))
      .mockResolvedValueOnce(ok({ stage: 'all-answered', mode: 'exam' }));
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(2);
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it('keeps a fully answered tutor session active even when its read has to be retried', async () => {
    getSessionQuestionMock
      .mockResolvedValueOnce(
        errorResult('INTERNAL_ERROR', 'Session unavailable'),
      )
      .mockResolvedValue(ok({ stage: 'all-answered', mode: 'tutor' }));

    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Session unavailable');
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
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(2);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
    expect(getPracticeSessionReviewMock).not.toHaveBeenCalled();
    expect(endPracticeSessionMock).not.toHaveBeenCalled();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it('lets the learner retry a failed exam review read without guessing the session mode', async () => {
    mockExamReviewNavigationSession();
    getPracticeSessionReviewMock.mockRejectedValueOnce(
      new Error('Review recovery failed'),
    );
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'all-answered', mode: 'exam' }),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Review recovery failed');
    await expect
      .element(screen.getByText('Tutor Session'))
      .not.toBeInTheDocument();
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionReviewMock).toHaveBeenCalledTimes(2);
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it.each(['on opening', 'after its last answer'])(
    'can submit a fully answered exam whose review fails to load %s',
    async (when) => {
      const onOpening = when === 'on opening';
      if (onOpening) mockExamReviewNavigationSession();
      const answered = onOpening
        ? null
        : await answerLastOutstandingQuestionWithoutNavigator();
      getSessionQuestionMock.mockResolvedValue(
        ok({ stage: 'all-answered', mode: 'exam' }),
      );
      getPracticeSessionReviewMock.mockResolvedValue(
        errorResult('INTERNAL_ERROR', 'Review unavailable'),
      );
      finalizeExamAnswersMock.mockResolvedValue(ok(completedExam().summary));
      await answered?.getByRole('button', { name: 'Next' }).click();
      const screen =
        answered ?? (await render(<PracticeSessionPageModelViewProbe />));
      await expect
        .element(screen.getByText('Review unavailable'))
        .toBeVisible();

      await screen.getByRole('button', { name: 'Submit exam' }).click();
      await screen.getByRole('button', { name: 'Confirm submit' }).click();
      await expect
        .poll(() => finalizeExamAnswersMock.mock.calls.length)
        .toBe(1);
    },
  );

  it.each(['tutor', 'exam'] as const)(
    'retries only results after an ended %s session fails its first summary read',
    async (mode) => {
      const { summary, endedReview } = completedExam();
      getSessionQuestionMock.mockResolvedValue(ok({ stage: 'over', mode }));
      getPracticeSessionSummaryMock
        .mockRejectedValueOnce(new Error('Summary recovery failed'))
        .mockResolvedValue(ok({ ...summary, mode }));
      getPracticeSessionReviewMock.mockResolvedValue(
        ok({ ...endedReview.data, mode }),
      );
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await expect
        .element(screen.getByRole('alert'))
        .toMatchTextContent('Summary recovery failed');
      await expect
        .element(
          screen.getByRole('button', {
            name: /^(Submit exam|End session|Review & Submit)$/,
          }),
        )
        .not.toBeInTheDocument();
      expect(getPracticeSessionReviewMock).not.toHaveBeenCalled();
      await screen.getByRole('button', { name: 'Try again' }).click();
      await expect
        .element(screen.getByTestId('active-view'))
        .toHaveTextContent('summary');
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
    },
  );

  it('stops before reading review if the results read returns an email conflict', async () => {
    getPracticeSessionSummaryMock.mockResolvedValueOnce(
      errorResult(
        'CONFLICT',
        UserConflictMessages.EmailOwnedByAnotherIdentity,
        {
          reason: ApplicationConflictReasons.UserEmailOwnedByAnotherIdentity,
        },
      ),
    );
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'over', mode: 'exam' }),
    );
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
      getSessionQuestionMock.mockResolvedValueOnce(
        ok({ stage: 'all-answered', mode: 'exam' }),
      );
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
    const stage =
      createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
    getSessionQuestionMock.mockReturnValueOnce(stage.promise);
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    await expect
      .element(screen.getByText('Tutor Session'))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'End session' }))
      .not.toBeInTheDocument();
    await screen.unmount();
    stage.resolve(ok({ stage: 'over', mode: 'exam' }));
  });

  it('retries the live choice on a question reopened after a failed review', async () => {
    // The other questions have answers. With no navigator, Next asks for
    // the first unanswered item and finds none after saving question 1.
    const screen = await answerLastOutstandingQuestionWithoutNavigator();
    getPracticeSessionReviewMock.mockRejectedValueOnce(
      new Error('Review unavailable'),
    );
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.element(screen.getByText('Review unavailable')).toBeVisible();

    await screen.getByRole('button', { name: 'Try again' }).click();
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
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
  });

  it.each(['tutor', 'exam'] as const)(
    'loads %s results on retry if the session ended after a failed opening read',
    async (mode) => {
      const { summary, endedReview } = completedExam();
      getSessionQuestionMock
        .mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce(ok({ stage: 'over', mode }));
      getPracticeSessionSummaryMock.mockResolvedValue(ok({ ...summary, mode }));
      getPracticeSessionReviewMock.mockResolvedValue(
        ok({ ...endedReview.data, mode }),
      );
      const screen = await render(<PracticeSessionPageModelViewProbe />);
      await expect
        .element(screen.getByRole('alert'))
        .toMatchTextContent('Offline');
      expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
      await screen.getByRole('button', { name: 'Try again' }).click();
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      expect(getSessionQuestionMock).toHaveBeenCalledTimes(2);
      expect(getPracticeSessionSummaryMock).toHaveBeenCalledExactlyOnceWith({
        sessionId: BROWSER_SESSION_ID,
      });
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
      expect(endPracticeSessionMock).not.toHaveBeenCalled();
    },
  );

  // Current explicit targets return an item or completion. Even if that
  // changes, the page follows the stage instead of guessing from the request.
  it('returns to review on an all-answered reply when opening a review question', async () => {
    mockExamReviewNavigationSession();
    getSessionQuestionMock.mockResolvedValue(
      ok({ stage: 'all-answered', mode: 'exam' }),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: /Open question 1/ }).click();
    await expect
      .poll(() => getPracticeSessionReviewMock.mock.calls.length)
      .toBe(2);
    expect(getSessionQuestionMock).toHaveBeenLastCalledWith({
      sessionId: BROWSER_SESSION_ID,
      questionId: BROWSER_QUESTION_1_ID,
    });
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    await expect
      .element(screen.getByRole('button', { name: 'Submit exam' }))
      .toBeEnabled();
    expect(getPracticeSessionSummaryMock).not.toHaveBeenCalled();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it('shows results when a tutor navigator read reports a committed end', async () => {
    const { summary, endedReview } = completedExam();
    getSessionQuestionMock.mockResolvedValueOnce(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'tutor',
            index: 0,
            total: 3,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    getPracticeSessionReviewMock.mockResolvedValue(
      ok({ ...endedReview.data, mode: 'tutor' }),
    );
    getPracticeSessionSummaryMock.mockResolvedValue(
      ok({ ...summary, mode: 'tutor' }),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    await expect
      .element(screen.getByRole('button', { name: 'End session' }))
      .not.toBeInTheDocument();
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(endPracticeSessionMock).not.toHaveBeenCalled();
  });

  it('retries only results if another tab ended the tutor session before End session', async () => {
    mockCompletedTutorSession(BROWSER_SESSION_ID);
    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'all-answered', mode: 'tutor' }),
    );
    endPracticeSessionMock.mockResolvedValueOnce(
      errorResult('CONFLICT', PracticeSessionConflictMessages.AlreadyEnded, {
        reason: PracticeSessionConflictReasons.AlreadyEnded,
      }),
    );
    getPracticeSessionSummaryMock.mockRejectedValueOnce(
      new Error('Results unavailable'),
    );
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    const end = screen.getByRole('button', { name: 'End session' });
    await end.last().click();
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Results unavailable');
    await expect.element(end).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    expect(endPracticeSessionMock).toHaveBeenCalledTimes(1);
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
  });
});
