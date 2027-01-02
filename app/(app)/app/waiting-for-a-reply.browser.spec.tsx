import {
  Activity,
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useState,
} from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { err } from '@/src/adapters/controllers/action-result';
import { submitAnswer } from '@/src/adapters/controllers/question-actions';
import type { Question } from '@/src/domain/entities';
import {
  createAttempt,
  createPracticeSession,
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
import { openPage, questionWithStem } from './shared/learner-page-test-helpers';
import {
  navigateAsNextDoes,
  sendAsNextDoes,
} from './shared/page-shell-test-helpers';
import {
  STANDARD_MUTATION_TIMEOUT_MS,
  STANDARD_READ_TIMEOUT_MS,
} from './shared/timeout-tiers';

const Address = createContext({ search: '', push: (_href: string) => {} });

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: use(Address).push }),
  useSearchParams: () => new URLSearchParams(use(Address).search),
}));

const user = createUser({ id: crypto.randomUUID() });

const question = questionWithStem('First stem');
const questions = [question, questionWithStem('Second stem')];

function sessionOn(mode: 'exam' | 'tutor', asked = questions) {
  return createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode,
    questionIds: asked.map(({ id }) => id),
  });
}

function answerTo(
  { id, revisionId, choices }: Question,
  { isCorrect }: { isCorrect: boolean },
) {
  const choice = choices.find((each) => each.isCorrect === isCorrect);
  if (!choice) throw new Error('The question needs such a choice');
  return createAttempt({
    id: crypto.randomUUID(),
    userId: user.id,
    questionId: id,
    questionRevisionId: revisionId,
    outcome: answeredOutcome(choice.id),
    isCorrect,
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
  const link = (name: string, leaves: boolean) => (
    <button
      type="button"
      onClick={() => navigateAsNextDoes(() => setHasLeft(leaves))}
    >
      {name}
    </button>
  );
  return (
    <>
      {link('Dashboard link', true)}
      {link('Link back', false)}
      {hasLeft ? <p>The dashboard</p> : null}
      <Activity mode={hasLeft ? 'hidden' : 'visible'}>{children}</Activity>
    </>
  );
}

/** Next keeps the page when only the part after the question mark changes. */
function PageWithAddress({ children }: { children: ReactNode }) {
  const [search, setSearch] = useState('');
  const push = (href: string) =>
    navigateAsNextDoes(() => setSearch(new URL(href, location.href).search));
  return <Address value={{ search, push }}>{children}</Address>;
}

async function open(page: ReactElement) {
  const {
    screen,
    button,
    rightChoice: choice,
    wrongChoice,
  } = await openPage(page);
  return {
    screen,
    button,
    choice,
    wrongChoice,
    loading: screen.getByText('Loading question…'),
  };
}

/** Once the answer has reached the server, which has not stored it yet. */
async function leaveAndReturn(
  { received }: ReturnType<typeof createServer>,
  { screen, button }: Awaited<ReturnType<typeof open>>,
) {
  await expect.poll(() => received).toContain('submitAnswer');
  await button('Dashboard link').click();
  await expect.element(screen.getByText('The dashboard')).toBeVisible();

  // The page asks for the bookmarks again. If it did not wait for the answer,
  // it would ask for its question first.
  const sentBefore = received.length;
  await button('Link back').click();
  await expect
    .poll(() => received.slice(sentBefore).join())
    .toMatch(/getBookmark/);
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

  it('lets the learner finish an exam on its last question', async () => {
    const session = sessionOn('exam', [question]);
    createServer({ questions, sessions: [session] }).hold(
      'getPracticeSessionReview',
    );
    const { button, choice } = await open(
      <PracticeSessionPageClient sessionId={session.id} />,
    );
    await expect.element(choice).toBeEnabled();

    // At once: after ten seconds the page gives up on the list.
    expect(button('Review & Submit')).toBeEnabled();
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
      attempts: [answerTo(question, { isCorrect: true })],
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

// The server answers with the next question that has no answer yet. In an exam,
// Next means the one that follows, and only the question list knows which it is.
it('goes to the following question of a reopened exam', async () => {
  const inOrder = [...questions, questionWithStem('Third stem')];
  const exam = createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode: 'exam',
    questionIds: inOrder.map(({ id }) => id),
    questionStates: inOrder.map(({ id, revisionId, choices }, index) => ({
      questionId: id,
      questionRevisionId: revisionId,
      markedForReview: false,
      latestSelectedChoiceId: null,
      latestIsCorrect: null,
      latestAnsweredAt: null,
      draftSelectedChoiceId: index === 1 ? (choices[0]?.id ?? null) : null,
    })),
  });
  const release = createServer({ questions: inOrder, sessions: [exam] }).hold(
    'getPracticeSessionReview',
  );
  const { screen, button, choice } = await open(
    <PracticeSessionPageClient sessionId={exam.id} />,
  );
  await expect.element(choice).toBeEnabled();
  await expect.element(button('Next')).toBeDisabled();

  release();
  await button('Next').click();

  await expect.element(screen.getByText('Second stem')).toBeVisible();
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

/** A learner tries a question again that they had wrong, and is yet to submit. */
async function chooseAgainInReview() {
  const reviewed = answerTo(question, { isCorrect: false });
  const server = createServer({ questions, attempts: [reviewed] });
  const page = await open(
    <PageThatCanBeLeft>
      <QuestionPageClient
        slug={question.slug}
        mode="review"
        from="history"
        attemptId={reviewed.id}
      />
    </PageThatCanBeLeft>,
  );
  await page.button('Try Again').click();
  await page.choice.click();
  return { server, page };
}

// The learner can be back before the answer is stored. The page must not read
// its question again until then.
describe('a page that is left and reopened while it sends an answer', () => {
  it('goes on to the next question of a tutor session', async () => {
    const session = sessionOn('tutor');
    const server = createServer({ questions, sessions: [session] });
    const release = server.hold('submitAnswer');
    const page = await open(
      <PageThatCanBeLeft>
        <PracticeSessionPageClient sessionId={session.id} />
      </PageThatCanBeLeft>,
    );
    await page.choice.click();

    await leaveAndReturn(server, page);
    release();

    await expect.element(page.screen.getByText('Second stem')).toBeVisible();
    await expect.element(page.choice).toBeEnabled();
  });

  it('goes on to another question in Quick Practice', async () => {
    const server = createServer({ questions });
    const release = server.hold('submitAnswer');
    const page = await open(
      <PageThatCanBeLeft>
        <QuickPracticeClient />
      </PageThatCanBeLeft>,
    );
    const stem = page.screen.getByText(/ stem$/);
    await page.choice.click();
    const answered = stem.element().textContent;

    await leaveAndReturn(server, page);
    release();

    await expect.element(page.choice).toBeEnabled();
    await expect.element(stem).not.toHaveTextContent(answered);
  });

  it('shows the reviewed answer, not the new one', async () => {
    const { server, page } = await chooseAgainInReview();
    const release = server.hold('submitAnswer');
    await page.button('Submit').click();

    await leaveAndReturn(server, page);
    release();

    await expect.element(page.button('Try Again')).toBeEnabled();
    await expect.element(page.wrongChoice).toBeChecked();
  });

  it('reads the question once, however often the learner returns', async () => {
    const { server, page } = await chooseAgainInReview();
    const release = server.hold('submitAnswer');
    await page.button('Submit').click();

    await leaveAndReturn(server, page);
    await leaveAndReturn(server, page);
    release();

    await expect.element(page.button('Try Again')).toBeEnabled();
    expect(
      server.received.filter((request) => request === 'getQuestionBySlug'),
    ).toHaveLength(2);
  });

  it('says that the answer was refused', async () => {
    const { server, page } = await chooseAgainInReview();
    vi.mocked(submitAnswer).mockImplementationOnce(() =>
      server.answer(
        'submitAnswer',
        async () => err('RATE_LIMITED', 'Too many requests.'),
        sendAsNextDoes,
      ),
    );
    const release = server.hold('submitAnswer');
    await page.button('Submit').click();

    await leaveAndReturn(server, page);
    release();

    await expect
      .element(page.screen.getByText('Too many requests.'))
      .toBeVisible();
    expect(server.takeRefusals()).toEqual([
      { request: 'submitAnswer', code: 'RATE_LIMITED' },
    ]);
  });
});

// Another status is another address, so its read does not wait either.
it('reads for another status in Quick Practice once the answer is stored', async () => {
  const server = createServer({ questions });
  const release = server.hold('submitAnswer');
  const { screen, choice, loading } = await open(
    <PageWithAddress>
      <QuickPracticeClient />
    </PageWithAddress>,
  );
  const stem = screen.getByText(/ stem$/);
  await choice.click();
  const answered = stem.element().textContent;
  await expect.poll(() => server.received).toContain('submitAnswer');

  await screen.getByRole('button', { name: /^Incorrect/ }).click();
  await expect.element(loading).toBeVisible();
  release();

  await expect.element(choice).toBeEnabled();
  await expect.element(stem).not.toHaveTextContent(answered);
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

  it('reads the question after a link and back, with no reply to the answer', async () => {
    const session = sessionOn('tutor');
    const server = createServer({ questions, sessions: [session] });
    server.hold('submitAnswer');
    const page = await open(
      <PageThatCanBeLeft>
        <PracticeSessionPageClient sessionId={session.id} />
      </PageThatCanBeLeft>,
    );
    await page.choice.click();
    await leaveAndReturn(server, page);
    await expect.element(page.loading).toBeVisible();

    await vi.advanceTimersByTimeAsync(STANDARD_MUTATION_TIMEOUT_MS);

    await expect.element(page.choice).toBeEnabled();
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
