import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { SaveExamDraftAnswerOutput } from '@/src/adapters/controllers/practice-controller';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import {
  createPostExamReview,
  createPostExamReviewRow,
  createSummary,
} from './use-practice-session-exam-results-continuity.fixtures';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_QUESTION_3_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  errorResult,
  finalizeExamAnswersMock,
  getCompletedSessionQuestionsWithFeedbackMock,
  getPracticeSessionReviewMock,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  mockCompletedTutorSession,
  mockExamReviewNavigationSession,
  PracticeSessionPageModelViewProbe,
  renderExamPageModel,
  saveExamDraftAnswerMock,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

function savedExamDraft(input: {
  questionId: string;
  draftSelectedChoiceId: string | null;
}) {
  return ok({
    ...input,
    markedForReview: false,
    latestSelectedChoiceId: null,
    latestIsCorrect: null,
    latestAnsweredAt: null,
    draftSavedAt: '2026-02-07T00:00:00.000Z',
    draftCumulativeMs: 1_000,
  });
}

function examQuestionAt(position: number) {
  return ok(
    createQuestionResponse({
      questionId:
        position === 0 ? BROWSER_QUESTION_1_ID : BROWSER_QUESTION_2_ID,
      choices: [CHOICE_1, CHOICE_2],
      session: {
        mode: 'exam',
        index: position,
        total: 2,
        isMarkedForReview: false,
      },
    }),
  );
}

function openExamQuestion(
  index: number,
  next?: ReturnType<typeof getSessionQuestionMock>,
) {
  getSessionQuestionMock.mockResolvedValueOnce(examQuestionAt(index));
  if (next) getSessionQuestionMock.mockReturnValueOnce(next);
  else getSessionQuestionMock.mockResolvedValue(examQuestionAt(1));
  mockBookmarksAndReview(
    createReviewResponse({
      mode: 'exam',
      totalCount: 2,
      answeredCount: 0,
      markedCount: 0,
      rows: [
        createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
        createReviewRow({ questionId: BROWSER_QUESTION_2_ID, order: 2 }),
      ],
    }),
  );
}

describe('an exam save on the session page (browser)', () => {
  it.each(['loaded', 'failed'] as const)(
    'ignores a late %s question read after opening another session',
    async (outcome) => {
      const pending =
        createDeferred<Awaited<ReturnType<typeof getSessionQuestionMock>>>();
      openExamQuestion(0, pending.promise);
      const page = await renderExamPageModel();
      page.result.current.onNextQuestion();
      await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
      const next = mockCompletedTutorSession();
      await page.rerender({ sessionId: next.sessionId });
      await expect
        .poll(() => page.result.current.summary?.sessionId)
        .toBe(next.sessionId);
      if (outcome === 'loaded') pending.resolve(examQuestionAt(1));
      else pending.reject(new Error('Old session unavailable'));
      await expect.poll(() => page.result.current.isPending).toBe(false);
      expect(page.result.current.loadState.status).toBe('ready');
      expect(page.result.current.question).toBeNull();
      expect(page.result.current.summary).toEqual(next);
    },
  );

  it.each(['saved', 'failed', 'expired'] as const)(
    'ignores a late %s draft response after opening another session',
    async (outcome) => {
      openExamQuestion(0);
      const save = createDeferred<ActionResult<SaveExamDraftAnswerOutput>>();
      saveExamDraftAnswerMock.mockReturnValueOnce(save.promise);
      const page = await renderExamPageModel();
      page.result.current.onSelectChoice(BROWSER_CHOICE_1_ID, 'pointer');
      await expect
        .poll(() => page.result.current.selectedChoiceId)
        .toBe(BROWSER_CHOICE_1_ID);
      page.result.current.onNextQuestion();
      await expect
        .poll(() => saveExamDraftAnswerMock.mock.calls.length)
        .toBe(1);

      const next = mockCompletedTutorSession();
      await page.rerender({ sessionId: next.sessionId });
      await expect
        .poll(() => page.result.current.summary?.sessionId)
        .toBe(next.sessionId);
      if (outcome === 'saved') {
        save.resolve(
          savedExamDraft({
            questionId: BROWSER_QUESTION_1_ID,
            draftSelectedChoiceId: BROWSER_CHOICE_1_ID,
          }),
        );
      } else if (outcome === 'failed') {
        save.reject(new Error('Lost response'));
      } else {
        save.resolve(
          errorResult('CONFLICT', 'Exam time has expired', {
            reason: 'exam_time_expired',
          }),
        );
      }
      await expect.poll(() => page.result.current.isPending).toBe(false);
      expect(getSessionQuestionMock.mock.calls).toEqual([
        [{ sessionId: BROWSER_SESSION_ID }],
        [{ sessionId: next.sessionId }],
      ]);
      expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
      expect(page.result.current.loadState.status).toBe('ready');
      expect(page.result.current.question).toBeNull();
      expect(page.result.current.summary).toEqual(next);
    },
  );

  it.each([
    { button: 'Next', index: 0 },
    { button: 'Review & Submit', index: 1 },
  ])(
    'takes no other choice while $button saves an exam choice',
    {
      meta: {
        ruleProof: {
          file: 'app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-exam-save.browser.spec.tsx',
          title: 'takes no other choice while $button saves an exam choice',
        },
      },
    },
    async ({ button, index }) => {
      const save = createDeferred<ActionResult<SaveExamDraftAnswerOutput>>();
      saveExamDraftAnswerMock.mockReturnValue(save.promise);
      openExamQuestion(index);

      const screen = await render(<PracticeSessionPageModelViewProbe />);
      const choiceA = screen.getByRole('radio', { name: 'Option A' });
      const choiceB = screen.getByRole('radio', { name: 'Option B' });
      const leave = screen.getByRole('button', { name: button, exact: true });
      await choiceA.click();
      await expect.element(choiceA).toBeChecked();
      await expect.element(choiceB).toBeEnabled();

      const jump = screen.getByRole('button', {
        name: index === 0 ? /^Question 2:/ : /^Question 1:/,
      });
      await expect.element(jump).toBeEnabled();
      await leave.click();

      await expect.element(choiceB).toBeDisabled();
      await expect.element(leave).toBeDisabled();

      // Native click is a no-op for a disabled button. A second save would
      // race the first destination, even if the server queues the two writes.
      const navigatorButton = jump.element();
      if (!(navigatorButton instanceof HTMLButtonElement)) {
        throw new Error('Expected a question button');
      }
      navigatorButton.click();
      const writes = saveExamDraftAnswerMock.mock.calls.length;
      save.resolve(
        savedExamDraft({
          questionId:
            index === 0 ? BROWSER_QUESTION_1_ID : BROWSER_QUESTION_2_ID,
          draftSelectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      );
      expect(writes).toBe(1);
      if (index === 0) {
        await expect
          .element(screen.getByTestId('question-id'))
          .toMatchTextContent(BROWSER_QUESTION_2_ID);
        await expect.element(choiceB).toBeEnabled();
        expect(getSessionQuestionMock).toHaveBeenCalledTimes(2);
        expect(getSessionQuestionMock).toHaveBeenLastCalledWith({
          sessionId: BROWSER_SESSION_ID,
          questionId: BROWSER_QUESTION_2_ID,
        });
      } else {
        await expect
          .element(screen.getByRole('heading', { name: 'Review & Submit' }))
          .toBeVisible();
        expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('requires confirmation to submit without a review after a failed read', async () => {
    getSessionQuestionMock.mockResolvedValue(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          choices: [CHOICE_1, CHOICE_2],
          session: {
            mode: 'exam',
            index: 0,
            total: 1,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    saveExamDraftAnswerMock.mockResolvedValue(
      savedExamDraft({
        questionId: BROWSER_QUESTION_1_ID,
        draftSelectedChoiceId: null,
      }),
    );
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
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect
      .element(screen.getByRole('button', { name: /^Question 1:/ }))
      .toBeVisible();
    getPracticeSessionReviewMock.mockRejectedValueOnce(
      new Error('Review unavailable'),
    );
    finalizeExamAnswersMock.mockRejectedValueOnce(
      new Error('Could not submit'),
    );
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Review unavailable');
    const submit = screen.getByRole('button', {
      name: /^(End session|Submit exam)$/,
    });
    await submit.click();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole('alertdialog', { name: 'Submit exam?' }))
      .toMatchTextContent(/unanswered questions that count toward your score/i);
    await screen.getByRole('button', { name: 'Cancel' }).click();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    await submit.click();
    await screen.getByRole('button', { name: 'Confirm submit' }).click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Could not submit');
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Review & Submit' }))
      .toBeVisible();
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(1);
  });

  it('remembers the exam when both a review question and the next review read fail', async () => {
    mockExamReviewNavigationSession();
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    getSessionQuestionMock.mockRejectedValueOnce(
      new Error('Question unavailable'),
    );
    await screen.getByRole('button', { name: /Open question 1/ }).click();
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('Question unavailable');
    getPracticeSessionReviewMock.mockRejectedValueOnce(
      new Error('Review unavailable'),
    );
    await screen
      .getByRole('button', { name: /^(End session|Review & Submit)$/ })
      .first()
      .click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Review unavailable');
    finalizeExamAnswersMock.mockRejectedValueOnce(
      new Error('Unexpected submit'),
    );
    await screen
      .getByRole('button', { name: /^(End session|Submit exam)$/ })
      .click();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole('alertdialog', { name: 'Submit exam?' }))
      .toBeVisible();
    await screen.getByRole('button', { name: 'Cancel' }).click();
    expect(finalizeExamAnswersMock).not.toHaveBeenCalled();
  });

  it('shows a failed exam submission on review and locks the questions while retrying', async () => {
    mockExamReviewNavigationSession();
    const retry =
      createDeferred<Awaited<ReturnType<typeof finalizeExamAnswersMock>>>();
    finalizeExamAnswersMock
      .mockRejectedValueOnce(new Error('Could not reach the server'))
      .mockReturnValueOnce(retry.promise);

    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    const submit = screen.getByRole('button', { name: 'Submit exam' });
    const confirm = screen.getByRole('button', { name: 'Confirm submit' });
    const question = screen.getByRole('button', { name: /Open question 1/ });
    await submit.click();
    await confirm.click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Could not reach the server');
    await expect.element(question).toBeEnabled();
    await submit.click();
    await confirm.click();
    await expect
      .element(screen.getByRole('button', { name: 'Submitting…' }))
      .toBeDisabled();
    await expect.element(question).toBeDisabled();
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    expect(finalizeExamAnswersMock.mock.calls[1]?.[0]).toEqual(
      finalizeExamAnswersMock.mock.calls[0]?.[0],
    );
    getCompletedSessionQuestionsWithFeedbackMock.mockResolvedValueOnce(
      ok({
        ...createPostExamReview(
          ...[
            BROWSER_QUESTION_1_ID,
            BROWSER_QUESTION_2_ID,
            BROWSER_QUESTION_3_ID,
          ].map((questionId, index) =>
            createPostExamReviewRow({ questionId, order: index + 1 }),
          ),
        ),
        sessionId: BROWSER_SESSION_ID,
      }),
    );
    const summary = createSummary({ sessionId: BROWSER_SESSION_ID });
    retry.resolve(
      ok({
        ...summary,
        totals: { ...summary.totals, correct: 3, accuracy: 1 },
      }),
    );
    await expect
      .element(screen.getByRole('heading', { name: 'Exam complete' }))
      .toBeVisible();
    await expect.element(screen.getByText(/3 of 3 correct/)).toBeVisible();
    expect(finalizeExamAnswersMock).toHaveBeenCalledTimes(2);
  });

  it('saves the choice and stays on its question when Try again follows a failed exam save', async () => {
    // Question 1 was skipped, so it is the next unanswered one.
    let savedChoiceId: string | null = null;
    const secondTry = createDeferred<ActionResult<SaveExamDraftAnswerOutput>>();
    getSessionQuestionMock.mockImplementation(async (input) => {
      const isFirstUnanswered = !(
        typeof input === 'object' &&
        input &&
        ('questionId' in input || 'fromIndex' in input)
      );
      const response = createQuestionResponse({
        questionId: isFirstUnanswered
          ? BROWSER_QUESTION_1_ID
          : BROWSER_QUESTION_2_ID,
        choices: [CHOICE_1, CHOICE_2],
        session: {
          mode: 'exam',
          index: isFirstUnanswered ? 0 : 1,
          total: 2,
          isMarkedForReview: false,
        },
      });
      return ok(
        isFirstUnanswered
          ? response
          : {
              ...response,
              item: {
                ...response.item,
                session: {
                  ...response.item.session,
                  draftSelectedChoiceId: savedChoiceId,
                },
              },
            },
      );
    });
    saveExamDraftAnswerMock
      .mockResolvedValueOnce(
        savedExamDraft({
          questionId: BROWSER_QUESTION_1_ID,
          draftSelectedChoiceId: null,
        }),
      )
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockReturnValueOnce(secondTry.promise);
    mockBookmarksAndReview(
      createReviewResponse({
        mode: 'exam',
        totalCount: 2,
        answeredCount: 0,
        markedCount: 0,
        rows: [
          createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
          createReviewRow({ questionId: BROWSER_QUESTION_2_ID, order: 2 }),
        ],
      }),
    );

    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await screen.getByRole('button', { name: 'Next', exact: true }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
    const choiceA = screen.getByRole('radio', { name: 'Option A' });
    await choiceA.click();
    await screen.getByRole('button', { name: 'Review & Submit' }).click();
    await expect.element(screen.getByText('Network unavailable')).toBeVisible();

    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    await tryAgain.click();
    await expect.element(tryAgain).toBeDisabled();
    savedChoiceId = BROWSER_CHOICE_1_ID;
    secondTry.resolve(
      savedExamDraft({
        questionId: BROWSER_QUESTION_2_ID,
        draftSelectedChoiceId: savedChoiceId,
      }),
    );

    await expect
      .element(screen.getByText('Network unavailable'))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
    await expect.element(choiceA).toBeChecked();
    expect(saveExamDraftAnswerMock).toHaveBeenLastCalledWith({
      sessionId: BROWSER_SESSION_ID,
      questionId: BROWSER_QUESTION_2_ID,
      selectedChoiceId: BROWSER_CHOICE_1_ID,
      cumulativeMs: expect.any(Number),
    });
    expect(saveExamDraftAnswerMock).toHaveBeenCalledTimes(3);
  });
});
