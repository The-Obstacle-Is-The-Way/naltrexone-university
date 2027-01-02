import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  connectPageTo,
  createInMemoryServer,
} from '@/app/(app)/app/shared/in-memory-server-test-helpers';
import { PageShell } from '@/app/(app)/app/shared/page-shell-test-helpers';
import { toQuestionRoute } from '@/lib/routes';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import type { Attempt, PracticeSession, Question } from '@/src/domain/entities';
import {
  createAttempt,
  createChoice,
  createPracticeSession,
  createQuestion,
  createUser,
} from '@/src/domain/test-helpers';
import { answeredOutcome } from '@/src/domain/value-objects';
import QuestionPageClient from './question-page-client';

const getQuestionBySlug = vi.mocked(questionViewActions.getQuestionBySlug);
const getPreviousAttempt = vi.mocked(questionViewActions.getPreviousAttempt);

afterEach(() => {
  vi.resetAllMocks();
});

const SLUG = 'updated-question';
const user = createUser();

/** Two versions of one question, with the same correct answer. */
function versionsOfQuestion() {
  const id = crypto.randomUUID();
  const version = (name: 'Older' | 'Newer') =>
    createQuestion({
      id,
      revisionId: crypto.randomUUID(),
      slug: SLUG,
      stemMd: `${name} stem`,
      explanationMd: `${name} explanation`,
      choices: [
        createChoice({
          questionId: id,
          label: 'A',
          textMd: 'Naltrexone',
          isCorrect: true,
          sortOrder: 1,
        }),
        createChoice({
          questionId: id,
          label: 'B',
          textMd: `${name} distractor`,
          sortOrder: 2,
        }),
      ],
    });
  return { older: version('Older'), newer: version('Newer') };
}

function wrongAnswerTo(question: Question, answeredAt: string) {
  const wrong = question.choices.find((choice) => !choice.isCorrect);
  if (!wrong) throw new Error('The question needs a wrong choice');
  return createAttempt({
    userId: user.id,
    questionId: question.id,
    questionRevisionId: question.revisionId,
    outcome: answeredOutcome(wrong.id),
    isCorrect: false,
    answeredAt: new Date(answeredAt),
  });
}

function connectToServer(data: {
  questions: readonly Question[];
  attempts?: readonly Attempt[];
  sessions?: readonly PracticeSession[];
}) {
  const server = createInMemoryServer({ user, ...data });
  connectPageTo(server);
  return server;
}

function open(page: ReactElement) {
  return render(page, { wrapper: PageShell });
}

function answerInAnotherTabAfterTheQuestionRead(
  { attempts }: ReturnType<typeof createInMemoryServer>,
  question: Question,
) {
  const readQuestion = getQuestionBySlug.getMockImplementation();
  if (!readQuestion) throw new Error('Connect the page to the server first');
  getQuestionBySlug.mockImplementationOnce(async (input) => {
    const result = await readQuestion(input);
    await attempts.insert(wrongAnswerTo(question, '2026-12-31T00:00:00.000Z'));
    return result;
  });
}

describe('a question updated after the learner answered it', () => {
  let older: Question;
  let newer: Question;
  let questions: readonly Question[];

  beforeEach(() => {
    ({ older, newer } = versionsOfQuestion());
    questions = [newer, older];
  });

  // BUG-400: the server grades the current version, whose choices differ.
  it('takes a new answer on the current version only', async () => {
    connectToServer({
      questions,
      attempts: [wrongAnswerTo(older, '2026-12-01T00:00:00.000Z')],
    });
    const screen = await open(
      <QuestionPageClient slug={SLUG} mode="review" from="history" />,
    );
    await expect.element(screen.getByText('Older explanation')).toBeVisible();

    await expect
      .element(screen.getByRole('button', { name: 'Try Again', exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(
        screen.getByRole('link', { name: 'Practice the current version' }),
      )
      .toHaveAttribute('href', toQuestionRoute(SLUG));

    await screen.rerender(<QuestionPageClient slug={SLUG} />);
    await screen.getByText('Newer distractor').click();
    await screen.getByRole('button', { name: 'Submit', exact: true }).click();

    await expect.element(screen.getByText('Newer explanation')).toBeVisible();
  });

  // The page holds the older choices, so this refusal stays. Trying again must
  // be a way out of it.
  it('recovers when the question is updated while its page is open', async () => {
    connectToServer({ questions: [older] });
    const screen = await open(<QuestionPageClient slug={SLUG} />);
    await screen.getByText('Older distractor').click();
    const server = connectToServer({ questions });

    await screen.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.element(screen.getByText('Choice not found')).toBeVisible();
    expect(server.takeRefusals()).toEqual([
      { request: 'submitAnswer', code: 'NOT_FOUND' },
    ]);
    await screen
      .getByRole('button', { name: 'Try again', exact: true })
      .click();

    await screen.getByText('Newer distractor').click();
    await screen.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.element(screen.getByText('Newer explanation')).toBeVisible();
  });

  it('shows the reviewed version again on the way back from the current one', async () => {
    connectToServer({
      questions,
      attempts: [wrongAnswerTo(older, '2026-12-01T00:00:00.000Z')],
    });
    const review = (
      <QuestionPageClient slug={SLUG} mode="review" from="history" />
    );
    const screen = await open(review);
    await expect.element(screen.getByText('Older explanation')).toBeVisible();
    await screen.rerender(<QuestionPageClient slug={SLUG} />);
    await expect.element(screen.getByText('Newer stem')).toBeVisible();

    await screen.rerender(review);

    await expect.element(screen.getByText('Older explanation')).toBeVisible();
    await expect.element(screen.getByText('Older stem')).toBeVisible();
    await expect
      .element(screen.getByText('Newer stem'))
      .not.toBeInTheDocument();
    // Once for each time the review opened, and never for the current version.
    expect(getPreviousAttempt).toHaveBeenCalledTimes(2);
  });

  // Next.js keeps one page for every address of a question.
  it('shows nothing of a session review in the review from Bookmarks', async () => {
    const session = createPracticeSession({
      userId: user.id,
      mode: 'tutor',
      questionIds: [older.id],
      endedAt: new Date('2026-12-01T01:00:00.000Z'),
      questionStates: [
        {
          questionId: older.id,
          questionRevisionId: older.revisionId,
          markedForReview: false,
          latestSelectedChoiceId: null,
          latestIsCorrect: null,
          latestAnsweredAt: null,
        },
      ],
    });
    connectToServer({ questions, sessions: [session] });
    const screen = await open(
      <QuestionPageClient slug={SLUG} mode="review" sessionId={session.id} />,
    );
    await expect.element(screen.getByText('Older explanation')).toBeVisible();

    await screen.rerender(
      <QuestionPageClient slug={SLUG} mode="review" from="bookmarks" />,
    );

    await expect.element(screen.getByText('Newer stem')).toBeVisible();
    await expect
      .element(screen.getByText('Older explanation'))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'Submit', exact: true }))
      .toBeVisible();
  });

  // BUG-401: the page reads the question first, then the learner's answer.
  it('explains the version it shows when the learner answers the newer one between its two reads', async () => {
    const server = connectToServer({
      questions,
      attempts: [wrongAnswerTo(older, '2026-12-01T00:00:00.000Z')],
    });
    answerInAnotherTabAfterTheQuestionRead(server, newer);

    const screen = await open(
      <QuestionPageClient slug={SLUG} mode="review" from="history" />,
    );

    await expect.element(screen.getByText('Older explanation')).toBeVisible();
    await expect.element(screen.getByText('Older stem')).toBeVisible();
    await expect
      .element(screen.getByRole('radio', { name: /Older distractor/ }))
      .toBeChecked();
    await expect
      .element(screen.getByText('Newer explanation'))
      .not.toBeInTheDocument();
  });

  it('stays unanswered when the learner first answers between its two reads', async () => {
    const server = connectToServer({ questions });
    answerInAnotherTabAfterTheQuestionRead(server, newer);

    const screen = await open(
      <QuestionPageClient slug={SLUG} mode="review" from="bookmarks" />,
    );

    await expect
      .element(screen.getByRole('button', { name: 'Submit', exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText('Newer stem')).toBeVisible();
    await expect
      .element(screen.getByText('Newer explanation'))
      .not.toBeInTheDocument();
  });
});
