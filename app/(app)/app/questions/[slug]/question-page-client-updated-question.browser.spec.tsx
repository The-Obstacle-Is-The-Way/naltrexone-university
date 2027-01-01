import {
  type ComponentPropsWithoutRef,
  type PropsWithChildren,
  startTransition,
} from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { toQuestionRoute } from '@/lib/routes';
import * as questionController from '@/src/adapters/controllers/question-controller';
import * as questionViewController from '@/src/adapters/controllers/question-view-controller';
import {
  FakeAttemptRepository,
  FakeAuthGateway,
  FakeIdempotencyKeyRepository,
  FakeLogger,
  FakePracticeSessionRepository,
  FakeQuestionRepository,
  FakeRateLimiter,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import {
  CheckEntitlementUseCase,
  GetNextQuestionUseCase,
  GetPreviousAttemptUseCase,
  GetQuestionForViewUseCase,
  SubmitAnswerUseCase,
} from '@/src/application/use-cases';
import type { PracticeSession, Question } from '@/src/domain/entities';
import {
  createAttempt,
  createChoice,
  createPracticeSession,
  createQuestion,
  createSubscription,
  createUser,
} from '@/src/domain/test-helpers';
import { answeredOutcome } from '@/src/domain/value-objects';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import {
  getPreviousAttempt,
  getQuestionBySlug,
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

/**
 * Sends the page's reads and answers through the real controllers and use
 * cases. Stubs accepted a choice that the server refuses (BUG-400), and gave
 * both reads of a review the same answer (BUG-401).
 */
function connectPageToServer(
  questions: FakeQuestionRepository,
  attempts: FakeAttemptRepository,
  ended: readonly PracticeSession[] = [],
) {
  const now = () => new Date('2026-12-31T12:00:00.000Z');
  const logger = new FakeLogger();
  const sessions = new FakePracticeSessionRepository(ended);
  const shared = {
    authGateway: new FakeAuthGateway(user),
    logger,
    checkEntitlementUseCase: new CheckEntitlementUseCase(
      new FakeSubscriptionRepository([
        createSubscription({
          userId: user.id,
          status: 'active',
          currentPeriodEnd: new Date('2027-01-31T00:00:00.000Z'),
        }),
      ]),
      now,
    ),
  };
  const viewDeps: questionViewController.QuestionViewControllerDeps = {
    ...shared,
    getQuestionForViewUseCase: new GetQuestionForViewUseCase(
      questions,
      attempts,
      sessions,
    ),
    getPreviousAttemptUseCase: new GetPreviousAttemptUseCase(
      attempts,
      questions,
      logger,
      sessions,
    ),
  };
  const answerDeps: questionController.QuestionControllerDeps = {
    ...shared,
    rateLimiter: new FakeRateLimiter(),
    idempotencyKeyRepository: new FakeIdempotencyKeyRepository(now),
    now,
    getNextQuestionUseCase: new GetNextQuestionUseCase(
      questions,
      attempts,
      sessions,
    ),
    submitAnswerUseCase: new SubmitAnswerUseCase(
      questions,
      attempts,
      sessions,
      logger,
    ),
  };
  getQuestionBySlug.mockImplementation((input) =>
    questionViewController.getQuestionBySlug(input, viewDeps),
  );
  getPreviousAttempt.mockImplementation((input) =>
    questionViewController.getPreviousAttempt(input, viewDeps),
  );
  submitAnswer.mockImplementation((input) =>
    questionController.submitAnswer(input, answerDeps),
  );
}

function answerInAnotherTabAfterTheQuestionRead(
  attempts: FakeAttemptRepository,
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
  let questions: FakeQuestionRepository;

  beforeEach(() => {
    ({ older, newer } = versionsOfQuestion());
    questions = new FakeQuestionRepository([newer, older]);
  });

  // BUG-400: the server grades the current version, whose choices differ.
  it('takes a new answer on the current version only', async () => {
    connectPageToServer(
      questions,
      new FakeAttemptRepository([
        wrongAnswerTo(older, '2026-12-01T00:00:00.000Z'),
      ]),
    );
    const screen = await render(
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
    connectPageToServer(
      new FakeQuestionRepository([older]),
      new FakeAttemptRepository([]),
    );
    const screen = await render(<QuestionPageClient slug={SLUG} />);
    await screen.getByText('Older distractor').click();
    connectPageToServer(questions, new FakeAttemptRepository([]));

    await screen.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.element(screen.getByText('Choice not found')).toBeVisible();
    await screen
      .getByRole('button', { name: 'Try again', exact: true })
      .click();

    await screen.getByText('Newer distractor').click();
    await screen.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.element(screen.getByText('Newer explanation')).toBeVisible();
  });

  it('shows the reviewed version again on the way back from the current one', async () => {
    connectPageToServer(
      questions,
      new FakeAttemptRepository([
        wrongAnswerTo(older, '2026-12-01T00:00:00.000Z'),
      ]),
    );
    const review = (
      <QuestionPageClient slug={SLUG} mode="review" from="history" />
    );
    const screen = await render(review);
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
    connectPageToServer(questions, new FakeAttemptRepository([]), [session]);
    const screen = await render(
      <QuestionPageClient slug={SLUG} mode="review" sessionId={session.id} />,
    );
    await expect.element(screen.getByText('Older explanation')).toBeVisible();

    // While Next.js has more reads to send, React holds a transition back.
    const otherReads = createDeferred<void>();
    startTransition(() => otherReads.promise);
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
    otherReads.resolve();
  });

  // BUG-401: the page reads the question first, then the learner's answer.
  it('explains the version it shows when the learner answers the newer one between its two reads', async () => {
    const attempts = new FakeAttemptRepository([
      wrongAnswerTo(older, '2026-12-01T00:00:00.000Z'),
    ]);
    connectPageToServer(questions, attempts);
    answerInAnotherTabAfterTheQuestionRead(attempts, newer);

    const screen = await render(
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
    const attempts = new FakeAttemptRepository([]);
    connectPageToServer(questions, attempts);
    answerInAnotherTabAfterTheQuestionRead(attempts, newer);

    const screen = await render(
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
