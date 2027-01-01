import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  connectPageTo,
  createInMemoryServer,
} from '@/app/(app)/app/shared/in-memory-server-test-helpers';
import { NotificationProvider } from '@/components/ui/notification-provider';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import type { PracticeSession } from '@/src/domain/entities';
import {
  createChoice,
  createPracticeSession,
  createQuestion,
  createUser,
} from '@/src/domain/test-helpers';
import QuestionPageClient from './question-page-client';

const user = createUser({ id: crypto.randomUUID() });
const questionId = crypto.randomUUID();
const question = createQuestion({
  id: questionId,
  slug: 'rated-question',
  choices: ['Naltrexone', 'Methadone'].map((textMd, index) =>
    createChoice({
      id: crypto.randomUUID(),
      questionId,
      textMd,
      isCorrect: index === 0,
      sortOrder: index + 1,
    }),
  ),
});

/** A tutor session that ends, or not, with its question unanswered. */
function sessionWith(endedAt: Date | null) {
  return createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode: 'tutor',
    questionIds: [questionId],
    endedAt,
  });
}

function openReview(sessionId: string) {
  return render(
    <QuestionPageClient
      slug={question.slug}
      mode="review"
      sessionId={sessionId}
    />,
    { wrapper: NotificationProvider },
  );
}

type Screen = Awaited<ReturnType<typeof openReview>>;

function connectTo(session: PracticeSession) {
  const server = createInMemoryServer({
    user,
    questions: [question],
    sessions: [session],
  });
  connectPageTo(server);
  return server;
}

async function expectFeedbackOnTheAnswer(
  server: ReturnType<typeof connectTo>,
  { practiceSessionId }: { practiceSessionId: string | null },
) {
  const answered = await server.attempts.findLatestByUserAndQuestion(
    user.id,
    questionId,
  );
  const expected = { attemptId: answered?.id, practiceSessionId };
  expect(server.feedback.recordCalls).toMatchObject([
    { kind: 'rating', ...expected },
    { kind: 'report', ...expected },
  ]);
}

async function answer(screen: Screen) {
  await screen.getByText('Naltrexone').click();
  await screen.getByRole('button', { name: 'Submit', exact: true }).click();
}

async function rateAndReport(screen: Screen) {
  await screen.getByRole('button', { name: 'Mark as helpful' }).click();
  await expect.element(screen.getByText('Rating saved')).toBeVisible();
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect
    .element(screen.getByText('Thanks — our editors will take a look.'))
    .toBeVisible();
}

afterEach(() => {
  vi.resetAllMocks();
});

// The server stores an independent answer outside the session, and refuses
// feedback that names both (BUG-415).
describe('feedback on an independent answer in the review of a session', () => {
  it('is stored after Answer as new', async () => {
    const session = sessionWith(new Date('2026-12-01T01:00:00.000Z'));
    const server = connectTo(session);
    vi.mocked(questionViewActions.getPreviousAttempt).mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
    });
    const screen = await openReview(session.id);
    await screen.getByRole('button', { name: 'Answer as new' }).click();
    await answer(screen);

    await rateAndReport(screen);

    await expectFeedbackOnTheAnswer(server, { practiceSessionId: null });
  });

  it('is stored while the session still runs', async () => {
    const session = sessionWith(null);
    const server = connectTo(session);
    const screen = await openReview(session.id);
    await answer(screen);

    await rateAndReport(screen);

    await expectFeedbackOnTheAnswer(server, { practiceSessionId: null });
  });
});

it('ties feedback on a retry to the session it was retried from', async () => {
  const session = sessionWith(new Date('2026-12-01T01:00:00.000Z'));
  const server = connectTo(session);
  const screen = await openReview(session.id);
  await screen.getByRole('button', { name: 'Try Again', exact: true }).click();
  await answer(screen);

  await rateAndReport(screen);

  await expectFeedbackOnTheAnswer(server, { practiceSessionId: session.id });
});
