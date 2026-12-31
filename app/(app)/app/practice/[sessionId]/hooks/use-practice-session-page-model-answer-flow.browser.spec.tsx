import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import { sessionQuestionResult } from '../session-question-test-helpers';

import {
  createChoice,
  createQuestionResponse,
  createReviewResponse,
} from './practice-session-page-model.browser.fixtures';
import {
  BROWSER_ATTEMPT_1_ID,
  BROWSER_CHOICE_1_ID,
  BROWSER_CHOICE_2_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  CHOICE_3,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  PracticeSessionPageModelHookProbe,
  PracticeSessionPageModelNavigationProbe,
  saveExamDraftAnswerMock,
  setupPracticeSessionPageModelBrowserSpec,
  submitAnswerMock,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

describe('usePracticeSessionPageModel (browser)', () => {
  it('saves the current exam draft before moving to the next question', async () => {
    getSessionQuestionMock
      .mockResolvedValueOnce(
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_1_ID,
            choices: [CHOICE_1, CHOICE_2, CHOICE_3],
            session: {
              mode: 'exam',

              deadlineAt: '2099-05-22T12:02:24.000Z',

              remainingMs: 72_000,

              index: 0,
              total: 2,
              isMarkedForReview: false,
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_2_ID,
            choices: [CHOICE_1, CHOICE_2, CHOICE_3],
            session: {
              mode: 'exam',

              deadlineAt: '2099-05-22T12:02:24.000Z',

              remainingMs: 72_000,

              index: 1,
              total: 2,
              isMarkedForReview: false,
            },
          }),
        ),
      );
    saveExamDraftAnswerMock.mockResolvedValue(
      ok({
        questionId: BROWSER_QUESTION_1_ID,
        markedForReview: false,
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: null,
        draftSelectedChoiceId: BROWSER_CHOICE_1_ID,
        draftSavedAt: '2026-02-07T00:00:00.000Z',
        draftCumulativeMs: 1_000,
      }),
    );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 2,
        answeredCount: 1,
        markedCount: 0,
      }),
    );

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'next-question' }).click();

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
    expect(saveExamDraftAnswerMock).toHaveBeenCalledWith({
      sessionId: BROWSER_SESSION_ID,
      questionId: BROWSER_QUESTION_1_ID,
      selectedChoiceId: BROWSER_CHOICE_1_ID,
      cumulativeMs: expect.any(Number),
    });
  });

  it('loads the current question and allows selecting a choice', async () => {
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
    submitAnswerMock.mockResolvedValue(
      ok({
        attemptId: BROWSER_ATTEMPT_1_ID,
        isCorrect: true,
        correctChoiceId: BROWSER_CHOICE_1_ID,
        explanationMd: 'Because',
        referenceMd: null,
        choiceExplanations: [],
      } satisfies SubmitAnswerOutput),
    );

    const screen = await render(<PracticeSessionPageModelHookProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_1_ID);
    await expect
      .element(screen.getByTestId('is-pending'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('can-submit'))
      .toMatchTextContent('false');
    expect(submitAnswerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        questionId: BROWSER_QUESTION_1_ID,
        choiceId: BROWSER_CHOICE_1_ID,
      }),
    );
  });

  it('uses transition pending state for session answer submit without switching to loading status', async () => {
    const deferred = createDeferred<ActionResult<SubmitAnswerOutput>>();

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
    submitAnswerMock.mockImplementation(async () => deferred.promise);

    const screen = await render(<PracticeSessionPageModelHookProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'submit-answer' }).click();

    await expect
      .element(screen.getByTestId('is-pending'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');

    deferred.resolve(
      ok({
        attemptId: BROWSER_ATTEMPT_1_ID,
        isCorrect: true,
        correctChoiceId: BROWSER_CHOICE_1_ID,
        explanationMd: 'Because',
        referenceMd: null,
        choiceExplanations: [],
      } satisfies SubmitAnswerOutput),
    );

    await expect
      .element(screen.getByTestId('is-pending'))
      .toMatchTextContent('false');
  });

  it('does not programmatically submit an active exam question before review', async () => {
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
    submitAnswerMock.mockResolvedValue(
      ok({
        attemptId: BROWSER_ATTEMPT_1_ID,
        isCorrect: true,
        correctChoiceId: null,
        explanationMd: null,
        referenceMd: null,
        choiceExplanations: [],
      }),
    );

    const screen = await render(<PracticeSessionPageModelHookProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'submit-answer' }).click();

    expect(submitAnswerMock).not.toHaveBeenCalled();
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(1);
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
  });

  it('restores draft selections when navigating away and back before submit', async () => {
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
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_2_ID,
            difficulty: 'easy',
            choices: [createChoice({ id: BROWSER_CHOICE_2_ID })],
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
        ),
      )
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
            draftSelectedChoiceId: BROWSER_CHOICE_1_ID,
            draftCumulativeMs: 1_000,
          },
        }),
      );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 2,
        answeredCount: 1,
        markedCount: 0,
      }),
    );

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_1_ID);
    await expect
      .element(screen.getByTestId('can-submit'))
      .toMatchTextContent('true');

    await screen.getByRole('button', { name: 'next-question' }).click();
    expect(getSessionQuestionMock).toHaveBeenNthCalledWith(2, {
      sessionId: BROWSER_SESSION_ID,
      fromIndex: 0,
    });
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);

    await screen.getByRole('button', { name: 'navigate-question-1' }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_1_ID);
    await expect
      .element(screen.getByTestId('can-submit'))
      .toMatchTextContent('true');
  });

  it('restores submitResult when navigating away and back after submitting in tutor mode', async () => {
    getSessionQuestionMock
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_1_ID,
          slug: 'question-1',
          stemMd: 'Question 1',
          difficulty: 'easy',
          choices: [CHOICE_1, CHOICE_2],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'tutor',

            deadlineAt: null,

            remainingMs: null,

            index: 0,
            total: 2,
            isMarkedForReview: false,
            latestSelectedChoiceId: null,
            latestIsCorrect: null,
          },
        }),
      )
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_2_ID,
          slug: 'question-2',
          stemMd: 'Question 2',
          difficulty: 'easy',
          choices: [CHOICE_3],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'tutor',

            deadlineAt: null,

            remainingMs: null,

            index: 1,
            total: 2,
            isMarkedForReview: false,
            latestSelectedChoiceId: null,
            latestIsCorrect: null,
          },
        }),
      )
      .mockResolvedValueOnce(
        sessionQuestionResult({
          questionId: BROWSER_QUESTION_1_ID,
          slug: 'question-1',
          stemMd: 'Question 1',
          difficulty: 'easy',
          choices: [CHOICE_1, CHOICE_2],
          superseded: false,
          answerKeyChanged: false,
          session: {
            sessionId: BROWSER_SESSION_ID,
            mode: 'tutor',

            deadlineAt: null,

            remainingMs: null,

            index: 0,
            total: 2,
            isMarkedForReview: false,
            latestSelectedChoiceId: BROWSER_CHOICE_1_ID,
            latestIsCorrect: false,
            previousSubmission: {
              correctChoiceId: BROWSER_CHOICE_2_ID,
              explanationMd: 'Because',
              referenceMd: null,
              choiceExplanations: [
                {
                  choiceId: BROWSER_CHOICE_1_ID,
                  displayLabel: 'A',
                  textMd: 'Option A',
                  isCorrect: false,
                  explanationMd: null,
                },
                {
                  choiceId: BROWSER_CHOICE_2_ID,
                  displayLabel: 'B',
                  textMd: 'Option B',
                  isCorrect: true,
                  explanationMd: 'This is correct.',
                },
              ],
            },
          },
        }),
      );

    submitAnswerMock.mockResolvedValue(
      ok({
        attemptId: BROWSER_ATTEMPT_1_ID,
        isCorrect: false,
        correctChoiceId: BROWSER_CHOICE_2_ID,
        explanationMd: 'Because',
        referenceMd: null,
        choiceExplanations: [
          {
            choiceId: BROWSER_CHOICE_1_ID,
            displayLabel: 'A',
            textMd: 'Option A',
            isCorrect: false,
            explanationMd: null,
          },
          {
            choiceId: BROWSER_CHOICE_2_ID,
            displayLabel: 'B',
            textMd: 'Option B',
            isCorrect: true,
            explanationMd: 'This is correct.',
          },
        ],
      }),
    );

    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'tutor',
        totalCount: 2,
        answeredCount: 0,
        markedCount: 0,
      }),
    );

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await expect
      .element(screen.getByTestId('has-submit-result'))
      .toMatchTextContent('false');

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_1_ID);

    await expect
      .element(screen.getByTestId('has-submit-result'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('submit-result-correct-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_2_ID);
    await expect
      .element(screen.getByTestId('submit-result-explanation-md'))
      .toMatchTextContent('Because');

    await screen.getByRole('button', { name: 'next-question' }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
    await expect
      .element(screen.getByTestId('has-submit-result'))
      .toMatchTextContent('false');

    await screen.getByRole('button', { name: 'navigate-question-1' }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_1_ID);
    await expect
      .element(screen.getByTestId('has-submit-result'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('submit-result-correct-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_2_ID);
    await expect
      .element(screen.getByTestId('submit-result-explanation-md'))
      .toMatchTextContent('Because');
  });

  it('locks selection when loading a previously answered question', async () => {
    getSessionQuestionMock.mockResolvedValue(
      sessionQuestionResult({
        questionId: BROWSER_QUESTION_1_ID,
        slug: 'question-1',
        stemMd: 'Question 1',
        difficulty: 'easy',
        choices: [CHOICE_1, CHOICE_2],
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
          latestSelectedChoiceId: BROWSER_CHOICE_2_ID,
          latestIsCorrect: false,
        },
      }),
    );
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 2,
        answeredCount: 1,
        markedCount: 0,
      }),
    );

    const screen = await render(<PracticeSessionPageModelHookProbe />);

    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('ready');

    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_2_ID);
    await expect
      .element(screen.getByTestId('can-submit'))
      .toMatchTextContent('false');

    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await expect
      .element(screen.getByTestId('selected-choice-id'))
      .toMatchTextContent(BROWSER_CHOICE_2_ID);
  });
});
