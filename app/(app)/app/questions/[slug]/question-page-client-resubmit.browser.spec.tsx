import type { ComponentPropsWithoutRef, PropsWithChildren } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { err } from '@/src/adapters/controllers/action-result';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  getPracticeSessionReview,
  getPreviousAttempt,
  getQuestionBySlug,
  QUESTION_PAGE_ATTEMPT_1_ID,
  QUESTION_PAGE_ATTEMPT_2_ID,
  QUESTION_PAGE_CHOICE_1_ID,
  QUESTION_PAGE_CHOICE_2_ID,
  QUESTION_PAGE_QUESTION_1_ID,
  reportClientErrorSpy,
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

const sessionId = crypto.randomUUID();

// A new object for each call, as a server action returns.
function loadedQuestion(attemptId: string | null = QUESTION_PAGE_ATTEMPT_1_ID) {
  return ok({
    questionId: QUESTION_PAGE_QUESTION_1_ID,
    slug: 'q-1',
    stemMd: 'Stem',
    difficulty: 'easy' as const,
    availability: 'available' as const,
    superseded: false,
    answerKeyChanged: false,
    review: { attemptId },
    choices: [
      { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
      { id: QUESTION_PAGE_CHOICE_2_ID, label: 'B', textMd: 'Choice B' },
    ],
  });
}

const savedAnswer = ok({
  kind: 'attempt' as const,
  sessionMode: null,
  attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
  selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
  isOmitted: false,
  isCorrect: true,
  correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
  explanationMd: 'The saved explanation.',
  referenceMd: null,
  choiceExplanations: [],
  answeredAt: '2026-02-01T00:00:00.000Z',
});

const unansweredItem = ok({
  kind: 'session_unanswered' as const,
  sessionMode: 'tutor' as const,
  correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
  explanationMd: 'The saved explanation.',
  referenceMd: null,
  choiceExplanations: [],
});

const newResult = ok({
  attemptId: QUESTION_PAGE_ATTEMPT_2_ID,
  isCorrect: false,
  correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
  explanationMd: 'The new explanation.',
  referenceMd: null,
  choiceExplanations: [],
});

const failure = err('INTERNAL_ERROR', 'Internal error');

function renderReview(ids: { attemptId?: string; sessionId?: string }) {
  return render(
    <QuestionPageClient slug="q-1" from="dashboard" mode="review" {...ids} />,
  );
}

type Screen = Awaited<ReturnType<typeof renderReview>>;

function button(screen: Screen, name: string) {
  return screen.getByRole('button', { name, exact: true });
}

async function submitWrongAnswerThatFails(screen: Screen) {
  submitAnswer.mockResolvedValueOnce(failure);
  await screen.getByText('Choice B').click();
  await button(screen, 'Submit').click();
  await expect.element(button(screen, 'Try again')).toBeEnabled();
}

async function expectOnlyTheNewResult(screen: Screen, savedAnswerReads = 1) {
  await expect.element(screen.getByText('The new explanation.')).toBeVisible();
  // Enabled again means the submit has ended, so anything it set off has
  // already run.
  await expect.element(button(screen, 'Try Again')).toBeEnabled();
  await expect
    .element(screen.getByText('Incorrect', { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole('radio', { name: /Choice B/ }))
    .toBeChecked();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  expect(getPreviousAttempt).toHaveBeenCalledTimes(savedAnswerReads);
}

// BUG-395: the page once took the end of a second submit for a fresh question
// load, and loaded the saved answer over the new result.
describe('sending an answer again after it failed, in a review (browser)', () => {
  beforeEach(() => {
    getQuestionBySlug.mockImplementation(async () => loadedQuestion());
    getPracticeSessionReview.mockResolvedValue(failure);
  });

  it('shows the new result after Practice Again', async () => {
    getPreviousAttempt.mockResolvedValue(savedAnswer);
    const screen = await renderReview({
      attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
    });
    await button(screen, 'Practice Again').click();
    await submitWrongAnswerThatFails(screen);

    submitAnswer.mockResolvedValueOnce(newResult);
    await button(screen, 'Submit').click();

    await expectOnlyTheNewResult(screen);
  });

  it('shows the new result after Answer as new', async () => {
    getPreviousAttempt
      .mockResolvedValueOnce(failure)
      .mockResolvedValue(savedAnswer);
    const screen = await renderReview({
      attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
    });
    await button(screen, 'Answer as new').click();
    await submitWrongAnswerThatFails(screen);

    submitAnswer.mockResolvedValueOnce(newResult);
    await button(screen, 'Submit').click();

    await expectOnlyTheNewResult(screen);
  });

  it('shows the new result for a session item left unanswered', async () => {
    getQuestionBySlug.mockImplementation(async () => loadedQuestion(null));
    getPreviousAttempt.mockResolvedValue(unansweredItem);
    const screen = await renderReview({ sessionId });
    await button(screen, 'Try Again').click();
    await submitWrongAnswerThatFails(screen);

    submitAnswer.mockResolvedValueOnce(newResult);
    await button(screen, 'Submit').click();

    await expectOnlyTheNewResult(screen);
  });

  it('shows the new result when the review had no saved answer', async () => {
    getQuestionBySlug.mockImplementation(async () => loadedQuestion(null));
    getPreviousAttempt.mockResolvedValue(failure);
    const screen = await renderReview({});
    await submitWrongAnswerThatFails(screen);

    submitAnswer.mockResolvedValueOnce(newResult);
    await button(screen, 'Submit').click();

    await expectOnlyTheNewResult(screen, 0);
  });

  it('hides the last error while the next submit runs, and shows a new one if it fails too', async () => {
    const secondSubmit = createDeferred<typeof failure>();
    getPreviousAttempt.mockResolvedValue(savedAnswer);
    const screen = await renderReview({
      attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
    });
    await button(screen, 'Practice Again').click();
    await submitWrongAnswerThatFails(screen);

    submitAnswer.mockReturnValueOnce(secondSubmit.promise);
    await button(screen, 'Submit').click();
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    await expect.element(button(screen, 'Submit')).toBeDisabled();

    secondSubmit.resolve(failure);
    await expect.element(screen.getByRole('alert')).toBeVisible();

    submitAnswer.mockResolvedValueOnce(newResult);
    await button(screen, 'Submit').click();
    await expectOnlyTheNewResult(screen);
  });

  it('reports an error that nobody expected, and takes the next submit', async () => {
    getPreviousAttempt.mockResolvedValue(savedAnswer);
    const screen = await renderReview({
      attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
    });
    await button(screen, 'Practice Again').click();
    await screen.getByText('Choice B').click();
    const unexpected = new Error('randomUUID exploded');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(crypto, 'randomUUID').mockImplementationOnce(() => {
      throw unexpected;
    });

    await button(screen, 'Submit').click();

    await expect
      .poll(() => reportClientErrorSpy.mock.calls)
      .toEqual([
        [
          unexpected,
          { component: 'UseQuestionPageModel', action: 'submitAnswer' },
        ],
      ]);
    submitAnswer.mockResolvedValueOnce(newResult);
    await button(screen, 'Submit').click();
    await expectOnlyTheNewResult(screen);
  });

  it('reloads the question and its saved answer on Try again', async () => {
    getPreviousAttempt.mockResolvedValue(savedAnswer);
    const screen = await renderReview({
      attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
    });
    await button(screen, 'Practice Again').click();
    await submitWrongAnswerThatFails(screen);

    await button(screen, 'Try again').click();

    await expect
      .element(screen.getByText('The saved explanation.'))
      .toBeVisible();
    await expect
      .element(screen.getByText('Correct', { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole('radio', { name: /Choice A/ }))
      .toBeChecked();
    await expect.element(button(screen, 'Try again')).not.toBeInTheDocument();
    expect(getQuestionBySlug).toHaveBeenCalledTimes(2);
    expect(getPreviousAttempt).toHaveBeenCalledTimes(2);
  });
});
