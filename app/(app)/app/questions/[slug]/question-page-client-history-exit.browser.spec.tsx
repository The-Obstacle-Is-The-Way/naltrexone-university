import type { ComponentPropsWithoutRef, PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { err } from '@/src/adapters/controllers/action-result';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  getPreviousAttempt,
  getQuestionBySlug,
  QUESTION_PAGE_ATTEMPT_1_ID,
  QUESTION_PAGE_CHOICE_1_ID,
  QUESTION_PAGE_CHOICE_2_ID,
  QUESTION_PAGE_QUESTION_1_ID,
  setupQuestionPageModelBrowserSpec,
  submitAnswer,
} from './hooks/use-question-page-model-test-helpers';
import QuestionPageClient from './question-page-client';

type LinkProps = PropsWithChildren<
  { href: string } & Omit<ComponentPropsWithoutRef<'a'>, 'href'>
>;

vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...props }: LinkProps) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

setupQuestionPageModelBrowserSpec();

const HISTORY_HREF = '/app/history?tab=questions&offset=20&limit=20';

const loadedQuestion = ok({
  questionId: QUESTION_PAGE_QUESTION_1_ID,
  slug: 'q-1',
  stemMd: 'Stem',
  difficulty: 'easy' as const,
  availability: 'available' as const,
  superseded: false,
  answerKeyChanged: false,
  review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
  choices: [
    { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
    { id: QUESTION_PAGE_CHOICE_2_ID, label: 'B', textMd: 'Choice B' },
  ],
});

const savedAnswer = ok({
  kind: 'attempt' as const,
  sessionMode: null,
  attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
  selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
  isOmitted: false,
  isCorrect: true,
  correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
  explanationMd: 'Because.',
  referenceMd: null,
  choiceExplanations: [],
  answeredAt: '2026-02-01T00:00:00.000Z',
});

const questionFailure = err('NOT_FOUND', 'Question not found');
const savedAnswerFailure = err('INTERNAL_ERROR', 'Internal error');

function renderHistoryQuestion(mode?: 'review') {
  return render(
    <QuestionPageClient
      slug="q-1"
      from="history"
      mode={mode}
      historyHref={HISTORY_HREF}
    />,
  );
}

type Screen = Awaited<ReturnType<typeof renderHistoryQuestion>>;

function backLinks(screen: Screen) {
  return screen.getByRole('link', { name: 'Back to History' });
}

async function expectOneBackLink(
  screen: Screen,
  place: 'beside the heading' | 'in the bottom bar',
) {
  await expect.element(backLinks(screen)).toHaveAttribute('href', HISTORY_HREF);
  expect(backLinks(screen).elements()).toHaveLength(1);
  const bottomBar = screen.getByTestId('bottom-action-bar').query();
  expect(bottomBar?.contains(backLinks(screen).element()) ?? false).toBe(
    place === 'in the bottom bar',
  );
}

// BUG-393: the bottom bar carries History's Back link, and some failures hide
// the bar. The page then has to show the link beside its heading instead.
describe('the way back to History (browser)', () => {
  it('stays when the first question load of a review fails', async () => {
    getQuestionBySlug.mockResolvedValue(questionFailure);

    const screen = await renderHistoryQuestion('review');

    await expect
      .element(screen.getByRole('button', { name: 'Try again' }))
      .toBeVisible();
    await expectOneBackLink(screen, 'beside the heading');
  });

  it('stays when the saved answer fails to load, and when retrying then fails', async () => {
    getQuestionBySlug.mockResolvedValue(loadedQuestion);
    getPreviousAttempt.mockResolvedValue(savedAnswerFailure);

    const screen = await renderHistoryQuestion('review');

    const retry = screen.getByRole('button', { name: 'Retry load' });
    await expect.element(retry).toBeVisible();
    await expectOneBackLink(screen, 'beside the heading');

    getQuestionBySlug.mockResolvedValue(questionFailure);
    await retry.click();

    await expect
      .element(screen.getByRole('button', { name: 'Try again' }))
      .toBeVisible();
    await expectOneBackLink(screen, 'beside the heading');
  });

  it('stays beside the heading while Retry load asks for the question again', async () => {
    const retriedQuestion = createDeferred<typeof loadedQuestion>();
    getQuestionBySlug.mockResolvedValueOnce(loadedQuestion);
    getQuestionBySlug.mockReturnValueOnce(retriedQuestion.promise);
    getPreviousAttempt.mockResolvedValueOnce(savedAnswerFailure);
    getPreviousAttempt.mockResolvedValueOnce(savedAnswer);

    const screen = await renderHistoryQuestion('review');
    await screen.getByRole('button', { name: 'Retry load' }).click();
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    await expectOneBackLink(screen, 'beside the heading');

    retriedQuestion.resolve(loadedQuestion);
    await expect
      .element(screen.getByRole('button', { name: 'Practice Again' }))
      .toBeVisible();
    await expectOneBackLink(screen, 'in the bottom bar');
  });

  it('waits for the bottom bar while a review loads', async () => {
    const question = createDeferred<typeof loadedQuestion>();
    const attempt = createDeferred<typeof savedAnswer>();
    getQuestionBySlug.mockReturnValue(question.promise);
    getPreviousAttempt.mockReturnValue(attempt.promise);

    const screen = await renderHistoryQuestion('review');
    await expect.element(screen.getByText('Loading question…')).toBeVisible();
    expect(backLinks(screen).elements()).toHaveLength(0);

    question.resolve(loadedQuestion);
    await expect.element(screen.getByText('Loading review…')).toBeVisible();
    expect(backLinks(screen).elements()).toHaveLength(0);

    attempt.resolve(savedAnswer);
    await expectOneBackLink(screen, 'in the bottom bar');
  });

  it('stays in the bottom bar when a question opened outside review fails to load', async () => {
    getQuestionBySlug.mockResolvedValue(questionFailure);

    const screen = await renderHistoryQuestion();

    await expect
      .element(screen.getByRole('button', { name: 'Try again' }))
      .toBeVisible();
    await expectOneBackLink(screen, 'in the bottom bar');
  });

  it('stays in the bottom bar when a new answer, then a reload, fails', async () => {
    getQuestionBySlug.mockResolvedValue(loadedQuestion);
    getPreviousAttempt.mockResolvedValue(savedAnswer);
    submitAnswer.mockResolvedValue(err('INTERNAL_ERROR', 'Internal error'));

    const screen = await renderHistoryQuestion('review');
    await screen.getByRole('button', { name: 'Practice Again' }).click();
    await screen.getByText('Choice B').click();
    await screen.getByRole('button', { name: 'Submit' }).click();

    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    await expect.element(tryAgain).toBeVisible();
    await expectOneBackLink(screen, 'in the bottom bar');

    getQuestionBySlug.mockResolvedValue(questionFailure);
    await tryAgain.click();

    await expect.poll(() => getQuestionBySlug.mock.calls.length).toBe(2);
    await expect.element(tryAgain).toBeVisible();
    await expect.element(screen.getByText('Choice B')).not.toBeInTheDocument();
    await expectOneBackLink(screen, 'in the bottom bar');
  });
});
