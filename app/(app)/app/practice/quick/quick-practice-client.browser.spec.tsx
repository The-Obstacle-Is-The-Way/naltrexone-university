import { afterEach, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { ROUTES } from '@/lib/routes';
import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import { ok } from '@/tests/test-helpers/ok';
import QuickPracticeClient from './quick-practice-client';

const { pushMock, useSearchParamsMock } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  useSearchParamsMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => useSearchParamsMock(),
}));

vi.mock('@/src/adapters/controllers/bookmark-actions', { spy: true });
vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-actions', { spy: true });

const getBookmarkQuestionIds = vi.mocked(
  bookmarkActions.getBookmarkQuestionIds,
);
const getNextQuestion = vi.mocked(questionActions.getNextQuestion);
const submitAnswer = vi.mocked(questionActions.submitAnswer);
const countAvailableQuestionsByStatus = vi.mocked(
  practiceActions.countAvailableQuestionsByStatus,
);

const fixtureQuestionId = crypto.randomUUID();
const fixtureChoiceAId = crypto.randomUUID();
const fixtureChoiceBId = crypto.randomUUID();

afterEach(() => {
  vi.resetAllMocks();
});

test('pushes a new status query param without scrolling', async () => {
  useSearchParamsMock.mockReturnValue(new URLSearchParams(''));
  getNextQuestion.mockResolvedValue(ok(null));
  getBookmarkQuestionIds.mockResolvedValue(ok({ questionIds: [] }));
  countAvailableQuestionsByStatus.mockResolvedValue(
    ok({ counts: { unanswered: 0, incorrect: 0, bookmarked: 0 } }),
  );

  const screen = await render(<QuickPracticeClient />);

  await screen
    .getByRole('button', { name: 'Incorrect (0)', exact: true })
    .click();

  expect(pushMock).toHaveBeenCalledWith(
    `${ROUTES.APP_PRACTICE_QUICK}?status=incorrect`,
    { scroll: false },
  );
});

test('removes the status query param without scrolling when toggling off', async () => {
  useSearchParamsMock.mockReturnValue(new URLSearchParams('status=incorrect'));
  getNextQuestion.mockResolvedValue(ok(null));
  getBookmarkQuestionIds.mockResolvedValue(ok({ questionIds: [] }));
  countAvailableQuestionsByStatus.mockResolvedValue(
    ok({ counts: { unanswered: 0, incorrect: 0, bookmarked: 0 } }),
  );

  const screen = await render(<QuickPracticeClient />);

  await screen
    .getByRole('button', { name: 'Unanswered (0)', exact: true })
    .click();

  expect(pushMock).toHaveBeenCalledWith(ROUTES.APP_PRACTICE_QUICK, {
    scroll: false,
  });
});

test('submits a keyboard-selected choice from the visible Submit action', async () => {
  useSearchParamsMock.mockReturnValue(new URLSearchParams(''));
  getNextQuestion.mockResolvedValue(
    ok(
      createNextQuestion({
        questionId: fixtureQuestionId,
        choices: [
          {
            id: fixtureChoiceAId,
            label: 'A',
            textMd: 'Choice Alpha',
            sortOrder: 1,
          },
          {
            id: fixtureChoiceBId,
            label: 'B',
            textMd: 'Choice Bravo',
            sortOrder: 2,
          },
        ],
      }),
    ),
  );
  submitAnswer.mockResolvedValue(
    ok({
      attemptId: crypto.randomUUID(),
      isCorrect: true,
      correctChoiceId: fixtureChoiceBId,
      explanationMd: null,
      referenceMd: null,
      choiceExplanations: [],
    }),
  );
  getBookmarkQuestionIds.mockResolvedValue(ok({ questionIds: [] }));
  countAvailableQuestionsByStatus.mockResolvedValue(
    ok({ counts: { unanswered: 1, incorrect: 1, bookmarked: 1 } }),
  );

  const screen = await render(<QuickPracticeClient />);
  const choiceA = screen.getByRole('radio', { name: 'Choice Alpha' });
  choiceA.element().focus();
  await expect.element(choiceA).toHaveFocus();
  await userEvent.keyboard('{ArrowDown}');

  await screen.getByRole('button', { name: 'Submit' }).click();

  await expect.poll(() => submitAnswer.mock.calls.length).toBe(1);
  expect(submitAnswer).toHaveBeenCalledWith(
    expect.objectContaining({ choiceId: fixtureChoiceBId }),
  );
  await screen.unmount();
});
