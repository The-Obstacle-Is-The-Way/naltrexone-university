import { Activity, type ReactElement, type ReactNode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { Question } from '@/src/domain/entities';
import {
  createAttempt,
  createChoice,
  createPracticeSession,
  createQuestion,
  createUser,
} from '@/src/domain/test-helpers';
import { answeredOutcome } from '@/src/domain/value-objects';
import PracticeSessionPageClient from './practice/[sessionId]/practice-session-page-client';
import QuickPracticeClient from './practice/quick/quick-practice-client';
import QuestionPageClient from './questions/[slug]/question-page-client';
import {
  connectPageTo,
  createInMemoryServer,
} from './shared/in-memory-server-test-helpers';
import {
  navigateAsNextDoes,
  PageShell,
} from './shared/page-shell-test-helpers';
import {
  STANDARD_MUTATION_TIMEOUT_MS,
  STANDARD_READ_TIMEOUT_MS,
} from './shared/timeout-tiers';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const user = createUser({ id: crypto.randomUUID() });

function questionWithStem(stemMd: string) {
  const id = crypto.randomUUID();
  return createQuestion({
    id,
    slug: id,
    stemMd,
    explanationMd: `Why: ${stemMd}`,
    choices: ['Naltrexone', 'Methadone'].map((textMd, index) =>
      createChoice({
        id: crypto.randomUUID(),
        questionId: id,
        textMd,
        isCorrect: index === 0,
        sortOrder: index + 1,
      }),
    ),
  });
}

const question = questionWithStem('First stem');
const questions = [question, questionWithStem('Second stem')];

function sessionOn(mode: 'exam' | 'tutor') {
  return createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode,
    questionIds: questions.map(({ id }) => id),
  });
}

function correctAnswerTo({ id, revisionId, choices }: Question) {
  const correct = choices.find(({ isCorrect }) => isCorrect);
  if (!correct) throw new Error('The question needs a correct choice');
  return createAttempt({
    userId: user.id,
    questionId: id,
    questionRevisionId: revisionId,
    outcome: answeredOutcome(correct.id),
    isCorrect: true,
  });
}

function createServer(seed: Parameters<typeof createInMemoryServer>[0]) {
  const server = createInMemoryServer({ user, ...seed });
  connectPageTo(server);
  return server;
}

/** Next keeps a page that the learner leaves, in a hidden Activity. */
function PageThatCanBeLeft({ children }: { children: ReactNode }) {
  const [hasLeft, setHasLeft] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => navigateAsNextDoes(() => setHasLeft(true))}
      >
        Dashboard link
      </button>
      {hasLeft ? <p>The dashboard</p> : null}
      <Activity mode={hasLeft ? 'hidden' : 'visible'}>{children}</Activity>
    </>
  );
}

async function open(page: ReactElement) {
  const screen = await render(page, { wrapper: PageShell });
  return {
    screen,
    button: (name: string) => screen.getByRole('button', { name, exact: true }),
    choice: screen.getByRole('radio', { name: 'Naltrexone' }),
    loading: screen.getByText('Loading question…'),
  };
}

afterEach(() => {
  vi.resetAllMocks();
});

// Next sends the requests of a page one after the other. A slow read for
// another part of the page must not hold up the question.
describe('a page whose question has arrived, while it reads something else', () => {
  it('lets the learner choose in an exam', async () => {
    const session = sessionOn('exam');
    createServer({ questions, sessions: [session] }).hold(
      'getPracticeSessionTiming',
    );
    const { choice } = await open(
      <PracticeSessionPageClient sessionId={session.id} />,
    );

    await expect.element(choice).toBeEnabled();
  });

  it('lets the learner go on in a tutor session', async () => {
    const session = sessionOn('tutor');
    const server = createServer({ questions, sessions: [session] });
    const { screen, button, choice } = await open(
      <PracticeSessionPageClient sessionId={session.id} />,
    );
    await expect.element(choice).toBeEnabled();

    server.hold('getPracticeSessionReview');
    server.hold('getQuestionRating');
    await choice.click();

    await expect.element(screen.getByText('Why: First stem')).toBeVisible();
    await expect.element(button('Next')).toBeEnabled();
  });

  it('lets the learner choose in Quick Practice', async () => {
    createServer({ questions }).hold('getBookmarkQuestionIds');
    const { choice } = await open(<QuickPracticeClient />);

    await expect.element(choice).toBeEnabled();
  });

  it('lets the learner practice a reviewed question again', async () => {
    createServer({
      questions,
      attempts: [correctAnswerTo(question)],
    }).hold('getQuestionRating');
    const { screen, button } = await open(
      <QuestionPageClient
        slug={question.slug}
        mode="review"
        from="bookmarks"
      />,
    );

    await expect.element(screen.getByText('Why: First stem')).toBeVisible();
    await expect.element(button('Practice Again')).toBeEnabled();
  });
});

describe('a page that waits for its question', () => {
  it('says so when Quick Practice opens', async () => {
    const release = createServer({ questions }).hold('getNextQuestion');
    const { choice, loading } = await open(<QuickPracticeClient />);

    await expect.element(loading).toBeVisible();

    release();
    await expect.element(choice).toBeEnabled();
    await expect.element(loading).not.toBeInTheDocument();
  });

  it('says so, without the last answer, on Next in Quick Practice', async () => {
    const server = createServer({ questions });
    const { screen, button, choice, loading } = await open(
      <QuickPracticeClient />,
    );
    await choice.click();
    await expect.element(screen.getByText(/^Why: /)).toBeVisible();

    server.hold('getNextQuestion');
    await button('Next').click();

    await expect.element(loading).toBeVisible();
    await expect.element(screen.getByText(/^Why: /)).not.toBeInTheDocument();
  });
});

describe('a page that sends an answer', () => {
  it('keeps the question and the choice on screen', async () => {
    createServer({ questions }).hold('submitAnswer');
    const { screen, button, choice, loading } = await open(
      <QuestionPageClient slug={question.slug} />,
    );
    await choice.click();

    await button('Submit').click();

    await expect.element(button('Submit')).toBeDisabled();
    await expect.element(screen.getByText('First stem')).toBeVisible();
    await expect.element(choice).toBeChecked();
    await expect.element(loading).not.toBeInTheDocument();
  });

  it('lets the learner leave before the reply', async () => {
    createServer({ questions }).hold('submitAnswer');
    const { screen, button, choice } = await open(
      <PageThatCanBeLeft>
        <QuestionPageClient slug={question.slug} />
      </PageThatCanBeLeft>,
    );
    await choice.click();
    await button('Submit').click();
    await expect.element(button('Submit')).toBeDisabled();

    await button('Dashboard link').click();

    await expect.element(screen.getByText('The dashboard')).toBeVisible();
    await expect.element(screen.getByText('First stem')).not.toBeVisible();
  });
});

// Next goes on waiting for a reply after the page has given up on it.
describe('a page that has given up on a reply', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the question again on Try again', async () => {
    const session = sessionOn('tutor');
    const release = createServer({ questions, sessions: [session] }).hold(
      'getSessionQuestion',
    );
    const { button, choice } = await open(
      <PracticeSessionPageClient sessionId={session.id} />,
    );

    await vi.advanceTimersByTimeAsync(STANDARD_READ_TIMEOUT_MS);
    await button('Try again').click();
    release();

    await expect.element(choice).toBeEnabled();
  });

  it('sends the answer again, which is stored once', async () => {
    const server = createServer({ questions });
    const { screen, button, choice } = await open(
      <QuestionPageClient slug={question.slug} />,
    );
    await choice.click();
    const release = server.hold('submitAnswer');
    await button('Submit').click();

    await vi.advanceTimersByTimeAsync(STANDARD_MUTATION_TIMEOUT_MS);
    await expect.element(screen.getByRole('alert')).toBeVisible();
    await button('Submit').click();
    release();

    await expect.element(screen.getByText('Why: First stem')).toBeVisible();
    await expect(server.attempts.countByUserId(user.id)).resolves.toBe(1);
  });
});
