import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { SaveExamDraftAnswerOutput } from '@/src/adapters/controllers/practice-controller';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  createQuestionResponse,
  createReviewResponse,
} from './practice-session-page-model.browser.fixtures';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  getNextQuestionMock,
  mockBookmarksAndReview,
  PracticeSessionPageModelViewProbe,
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

describe('an exam save on the session page (browser)', () => {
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
      getNextQuestionMock.mockResolvedValue(
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_1_ID,
            choices: [CHOICE_1, CHOICE_2],
            session: {
              mode: 'exam',
              index,
              total: 2,
              isMarkedForReview: false,
            },
          }),
        ),
      );
      mockBookmarksAndReview(
        createReviewResponse({
          mode: 'exam',
          totalCount: 2,
          answeredCount: 0,
          markedCount: 0,
        }),
      );

      const screen = await render(<PracticeSessionPageModelViewProbe />);
      const choiceA = screen.getByRole('radio', { name: 'Option A' });
      const choiceB = screen.getByRole('radio', { name: 'Option B' });
      const leave = screen.getByRole('button', { name: button, exact: true });
      await choiceA.click();
      await expect.element(choiceA).toBeChecked();
      await expect.element(choiceB).toBeEnabled();

      await leave.click();

      await expect.element(choiceB).toBeDisabled();
      await expect.element(leave).toBeDisabled();

      save.resolve(
        savedExamDraft({
          questionId: BROWSER_QUESTION_1_ID,
          draftSelectedChoiceId: BROWSER_CHOICE_1_ID,
        }),
      );
      // The page goes on once the save answers.
      await expect
        .poll(() => choiceB.query()?.matches(':disabled') ?? false)
        .toBe(false);
    },
  );

  it('saves the choice and stays on its question when Try again follows a failed exam save', async () => {
    // Question 1 was skipped, so it is the next unanswered one.
    let savedChoiceId: string | null = null;
    const secondTry = createDeferred<ActionResult<SaveExamDraftAnswerOutput>>();
    getNextQuestionMock.mockImplementation(async (input) => {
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
              session: {
                ...response.session,
                draftSelectedChoiceId: savedChoiceId,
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
