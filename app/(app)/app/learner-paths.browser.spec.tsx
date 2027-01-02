import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXAM_SECONDS_PER_QUESTION } from '@/src/domain/services';
import {
  createAttempt,
  createPracticeSession,
  createUser,
} from '@/src/domain/test-helpers';
import { answeredOutcome } from '@/src/domain/value-objects';
import { advanceClockTo } from '@/tests/test-helpers/advance-clock-to';
import PracticeSessionPageClient from './practice/[sessionId]/practice-session-page-client';
import { navigateTo } from './practice/client-navigation';
import PracticePageClient from './practice/practice-page-client';
import { SESSION_COUNT_MAX } from './practice/practice-page-session-start';
import QuickPracticeClient from './practice/quick/quick-practice-client';
import QuestionPageClient from './questions/[slug]/question-page-client';
import * as clientActions from './shared/client-actions';
import {
  connectPageTo,
  createInMemoryServer,
} from './shared/in-memory-server-test-helpers';
import { openPage, questionWithStem } from './shared/learner-page-test-helpers';

vi.mock('./practice/client-navigation', { spy: true });
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const user = createUser({ id: crypto.randomUUID() });
const question = questionWithStem('First stem');
const questions = [question, questionWithStem('Second stem')];

type PracticeSession = ReturnType<typeof createPracticeSession>;

function createServer(seed: Parameters<typeof createInMemoryServer>[0] = {}) {
  const server = createInMemoryServer({ user, questions, ...seed });
  connectPageTo(server);
  return server;
}

function openSession(mode: 'exam' | 'tutor'): PracticeSession {
  return createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode,
    questionIds: questions.map(({ id }) => id),
  });
}

const SECONDS_LEFT = 5;

/** An exam of one question whose time is almost up. */
function examAlmostOver(): PracticeSession {
  return createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode: 'exam',
    questionIds: [question.id],
    startedAt: new Date(
      Date.now() - (EXAM_SECONDS_PER_QUESTION - SECONDS_LEFT) * 1_000,
    ),
  });
}

async function goPastTheEnd({ startedAt }: PracticeSession, seconds: number) {
  await advanceClockTo(
    startedAt.getTime() + (EXAM_SECONDS_PER_QUESTION + seconds) * 1_000,
  );
}

/** The countdown ticks once a second, so it reaches zero up to a second late. */
const runOutOfTime = (exam: PracticeSession) => goPastTheEnd(exam, 1);

function wrongAnswer() {
  const wrong = question.choices.find(({ isCorrect }) => !isCorrect);
  if (!wrong) throw new Error('The question needs a wrong choice');
  return createAttempt({
    id: crypto.randomUUID(),
    userId: user.id,
    questionId: question.id,
    questionRevisionId: question.revisionId,
    outcome: answeredOutcome(wrong.id),
    isCorrect: false,
  });
}

/** An ended session in which the learner left the question unanswered. */
function endedWithoutAnAnswer(): PracticeSession {
  return createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode: 'tutor',
    questionIds: [question.id],
    endedAt: new Date(),
    questionStates: [
      {
        questionId: question.id,
        questionRevisionId: question.revisionId,
        markedForReview: false,
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: null,
      },
    ],
  });
}

async function answerAgainFrom(from: string) {
  const earlier = wrongAnswer();
  const server = createServer({ attempts: [earlier] });
  const { screen, button, rightChoice } = await openPage(
    <QuestionPageClient
      slug={question.slug}
      mode="review"
      from={from}
      attemptId={earlier.id}
    />,
  );
  await button('Try Again').click();
  await rightChoice.click();
  await button('Submit').click();
  await expect.element(button('Practice Again')).toBeVisible();
  await expect.element(screen.getByText('Why: First stem')).toBeVisible();
  return server;
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

type Path = {
  learner: string;
  sends: (keyof typeof clientActions)[];
  walk: () => Promise<ReturnType<typeof createServer>>;
};

const paths: Path[] = [
  {
    learner: 'starts the largest session that the page offers',
    sends: [
      'getIncompletePracticeSession',
      'getTags',
      'countAvailableQuestions',
      'startPracticeSession',
    ],
    async walk() {
      vi.mocked(navigateTo).mockReturnValue(undefined);
      const server = createServer({
        questions: Array.from({ length: SESSION_COUNT_MAX }, (_, index) =>
          questionWithStem(`Stem ${index + 1}`),
        ),
      });
      const { screen, button } = await openPage(<PracticePageClient />);
      await expect
        .element(screen.getByText(`${SESSION_COUNT_MAX} questions available.`))
        .toBeVisible();
      await screen.getByLabelText('Questions').fill(String(SESSION_COUNT_MAX));
      await button('Start session').click();
      await expect.poll(() => vi.mocked(navigateTo).mock.calls.length).toBe(1);
      return server;
    },
  },
  {
    learner: 'abandons an exam with a saved answer',
    sends: ['saveExamDraftAnswer', 'discardPracticeSession'],
    async walk() {
      const session = openSession('exam');
      const server = createServer({ sessions: [session] });
      const exam = await openPage(
        <PracticeSessionPageClient sessionId={session.id} />,
      );
      await exam.rightChoice.click();
      await exam.button('Next').click();
      await expect.element(exam.screen.getByText('Second stem')).toBeVisible();
      await exam.screen.unmount();

      const { button } = await openPage(<PracticePageClient />);
      await button('Abandon session').click();
      await button('Abandon anyway').click();
      await expect.element(button('Start session')).toBeVisible();
      return server;
    },
  },
  {
    learner: 'takes an exam, leaves a question open and reads the answers',
    sends: [
      'getSessionQuestion',
      'getPracticeSessionTiming',
      'getPracticeSessionReview',
      'setPracticeSessionQuestionMark',
      'saveExamDraftAnswer',
      'finalizeExamAnswers',
      'getCompletedSessionQuestionsWithFeedback',
    ],
    async walk() {
      const session = openSession('exam');
      const server = createServer({ sessions: [session] });
      const { screen, button, rightChoice } = await openPage(
        <PracticeSessionPageClient sessionId={session.id} />,
      );
      await expect.element(screen.getByText('Question 1 of 2')).toBeVisible();
      await button('Mark for review').click();
      await expect.element(button('Unmark review')).toBeVisible();
      await button('Next').click();
      await expect.element(screen.getByText('Second stem')).toBeVisible();
      await rightChoice.click();
      await button('Review & Submit').click();
      await button('Submit exam').click();
      await button('Confirm submit').click();
      await expect.element(screen.getByText('Why: First stem')).toBeVisible();
      return server;
    },
  },
  {
    learner: 'runs out of time in an exam',
    sends: ['submitExpiredExam'],
    async walk() {
      vi.useFakeTimers();
      const session = examAlmostOver();
      const server = createServer({ sessions: [session] });
      const { screen, rightChoice } = await openPage(
        <PracticeSessionPageClient sessionId={session.id} />,
      );
      await rightChoice.click();

      await runOutOfTime(session);

      await expect.element(screen.getByText('100%')).toBeVisible();
      return server;
    },
  },
  {
    learner: 'answers, goes back, rates and ends a tutor session',
    sends: [
      'submitAnswer',
      'getQuestionRating',
      'rateQuestion',
      'endPracticeSession',
    ],
    async walk() {
      const session = openSession('tutor');
      const server = createServer({ sessions: [session] });
      const { screen, button, wrongChoice } = await openPage(
        <PracticeSessionPageClient sessionId={session.id} />,
      );
      await wrongChoice.click();
      await expect.element(screen.getByText('Why: First stem')).toBeVisible();
      await button('Next').click();
      await expect.element(screen.getByText('Second stem')).toBeVisible();
      await button('Previous').click();
      await expect.element(screen.getByText('Why: First stem')).toBeVisible();
      await button('Mark as helpful').click();
      await expect.element(screen.getByText('Rating saved')).toBeVisible();
      await button('End session').first().click();
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      return server;
    },
  },
  {
    learner: 'ends a tutor session without an answer',
    sends: ['endPracticeSession'],
    async walk() {
      const session = openSession('tutor');
      const server = createServer({ sessions: [session] });
      const { screen, button } = await openPage(
        <PracticeSessionPageClient sessionId={session.id} />,
      );
      await button('End session').first().click();
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      return server;
    },
  },
  {
    learner: 'answers and bookmarks in Quick Practice',
    sends: [
      'getNextQuestion',
      'countAvailableQuestionsByStatus',
      'getBookmarkQuestionIds',
      'setBookmark',
      'submitAnswer',
    ],
    async walk() {
      const server = createServer();
      const { screen, button, rightChoice } = await openPage(
        <QuickPracticeClient />,
      );
      await rightChoice.click();
      // Either question can come first.
      await expect.element(screen.getByText(/^Why: /)).toBeVisible();
      await button('Bookmark').click();
      await expect.element(button('Remove bookmark')).toBeVisible();
      return server;
    },
  },
  {
    learner: 'reviews an answer, bookmarks the question and reports it',
    sends: [
      'getQuestionBySlug',
      'getPreviousAttempt',
      'getBookmarkStatus',
      'setBookmark',
      'submitQuestionReport',
    ],
    async walk() {
      const earlier = wrongAnswer();
      const server = createServer({ attempts: [earlier] });
      const { screen, button } = await openPage(
        <QuestionPageClient
          slug={question.slug}
          mode="review"
          attemptId={earlier.id}
        />,
      );
      await button('Bookmark').click();
      await expect.element(button('Remove bookmark')).toBeVisible();
      await button('Give feedback').click();
      await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
      await button('Submit feedback').click();
      await expect
        .element(screen.getByText('Thanks — our editors will take a look.'))
        .toBeVisible();
      return server;
    },
  },
  {
    learner: 'comes back to a session that has ended',
    sends: ['getPracticeSessionSummary'],
    async walk() {
      const session = endedWithoutAnAnswer();
      const server = createServer({ sessions: [session] });
      const { screen } = await openPage(
        <PracticeSessionPageClient sessionId={session.id} />,
      );
      await expect
        .element(screen.getByRole('heading', { name: 'Session Summary' }))
        .toBeVisible();
      return server;
    },
  },
];

// The server fails a test when it refuses a request that the test does not
// expect, so each path proves that the server takes what the page sends.
it.each(paths)('a learner who $learner', async ({ sends, walk }) => {
  const server = await walk();

  expect([...server.answered]).toEqual(expect.arrayContaining(sends));
});

it('has a path for every request that a page can send', () => {
  const sent = new Set(paths.flatMap(({ sends }) => sends));
  expect([...sent].sort()).toEqual(Object.keys(clientActions).sort());
});

describe('a question that the learner answers again', () => {
  it.each(['history', 'dashboard', 'bookmarks', 'a link'])(
    'takes the answer from %s',
    async (from) => {
      const server = await answerAgainFrom(from);

      await expect(server.attempts.countByUserId(user.id)).resolves.toBe(2);
    },
  );

  it('takes the answer that a session went without', async () => {
    const session = endedWithoutAnAnswer();
    const server = createServer({ sessions: [session] });
    const { button, rightChoice } = await openPage(
      <QuestionPageClient
        slug={question.slug}
        mode="review"
        from="summary"
        sessionId={session.id}
      />,
    );
    await button('Try Again').click();
    await rightChoice.click();
    await button('Submit').click();

    await expect.element(button('Practice Again')).toBeVisible();
    await expect(server.attempts.countByUserId(user.id)).resolves.toBe(1);
  });
});

describe('a refusal that the page understands', () => {
  it('shows the results when another tab has ended the exam', async () => {
    const session = openSession('exam');
    const server = createServer({ sessions: [session] });
    const { screen, button, rightChoice } = await openPage(
      <PracticeSessionPageClient sessionId={session.id} />,
    );
    await rightChoice.click();
    await server.sessions.end(session.id, user.id, new Date());

    await button('Next').click();

    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    expect(server.takeRefusals()).toEqual([
      { request: 'saveExamDraftAnswer', code: 'CONFLICT' },
    ]);
  });

  it('submits again when it reached zero before the server', async () => {
    vi.useFakeTimers();
    const session = examAlmostOver();
    let serverIsBehindMs = 0;
    const server = createServer({
      sessions: [session],
      now: () => new Date(Date.now() - serverIsBehindMs),
    });
    const { screen, rightChoice } = await openPage(
      <PracticeSessionPageClient sessionId={session.id} />,
    );
    await rightChoice.click();
    serverIsBehindMs = 2_000;

    await runOutOfTime(session);
    await expect.poll(() => server.refusals).toHaveLength(1);
    expect(server.takeRefusals()).toEqual([
      { request: 'submitExpiredExam', code: 'CONFLICT' },
    ]);
    await goPastTheEnd(session, 11);

    await expect.element(screen.getByText('100%')).toBeVisible();
  });
});
