import { Activity } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  connectPageTo,
  createInMemoryServer,
} from '@/app/(app)/app/shared/in-memory-server-test-helpers';
import { NotificationProvider } from '@/components/ui/notification-provider';
import {
  createChoice,
  createPracticeSession,
  createQuestion,
  createUser,
} from '@/src/domain/test-helpers';
import PracticeSessionPageClient from '../practice-session-page-client';

const user = createUser({ id: crypto.randomUUID() });

function questionWithStem(stemMd: string) {
  const id = crypto.randomUUID();
  return createQuestion({
    id,
    slug: id,
    stemMd,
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

const first = questionWithStem('First stem');
const second = questionWithStem('Second stem');

/**
 * A tutor session on the real server code. Made-up replies hid two requests
 * that the server refused: one with an attempt that does not exist (BUG-403)
 * and a report with no details (BUG-406).
 */
async function openTutorSession() {
  const session = createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode: 'tutor',
    questionIds: [first.id, second.id],
  });
  const server = createInMemoryServer({
    user,
    questions: [first, second],
    sessions: [session],
  });
  connectPageTo(server);
  // Next keeps recently visited routes mounted inside a hidden Activity.
  const page = (mode: 'visible' | 'hidden') => (
    <Activity mode={mode}>
      <PracticeSessionPageClient sessionId={session.id} />
    </Activity>
  );
  const screen = await render(page('visible'), {
    wrapper: NotificationProvider,
  });
  await expect.element(screen.getByText('First stem')).toBeVisible();

  return {
    screen,
    session,
    feedback: server.feedback,
    button: (name: string) => screen.getByRole('button', { name }),
    answer: () => screen.getByRole('radio', { name: 'Naltrexone' }).click(),
    leave: () => screen.rerender(page('hidden')),
    comeBack: () => screen.rerender(page('visible')),
    storedAnswer: () =>
      server.attempts.findLatestByUserAndQuestion(user.id, first.id),
  };
}

type TutorSession = Awaited<ReturnType<typeof openTutorSession>>;

/** The server sends a reopened answer without the ID of its attempt. */
async function reopenTheAnswer({ screen, button, answer }: TutorSession) {
  await answer();
  await button('Next').click();
  await expect.element(screen.getByText('Second stem')).toBeVisible();
  await button('Previous').click();
  await expect.element(screen.getByText('First stem')).toBeVisible();
}

describe('feedback in a practice session', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('saves a rating of an answer reopened from its session', async () => {
    const page = await openTutorSession();
    await reopenTheAnswer(page);

    await page.button('Mark as helpful').click();

    await expect.element(page.screen.getByText('Rating saved')).toBeVisible();
    expect(page.feedback.recordCalls).toMatchObject([
      {
        kind: 'rating',
        rating: 'helpful',
        questionId: first.id,
        practiceSessionId: page.session.id,
        attemptId: null,
      },
    ]);
  });

  it('sends a report about an answer reopened from its session', async () => {
    const page = await openTutorSession();
    await reopenTheAnswer(page);

    await page.button('Give feedback').click();
    const form = page.screen.getByRole('dialog');
    await form.getByRole('radio', { name: 'Ambiguous wording' }).click();
    await form.getByRole('textbox').fill('The stem is unclear.');
    await form.getByRole('button', { name: 'Submit feedback' }).click();

    await expect
      .poll(() => page.feedback.recordCalls)
      .toMatchObject([
        {
          kind: 'report',
          comment: 'The stem is unclear.',
          questionId: first.id,
          practiceSessionId: page.session.id,
          attemptId: null,
        },
      ]);
  });

  it('sends a report with no details', async () => {
    const page = await openTutorSession();
    await page.answer();

    await page.button('Give feedback').click();
    const form = page.screen.getByRole('dialog');
    await form.getByRole('radio', { name: 'Typo or formatting' }).click();
    await form.getByRole('button', { name: 'Submit feedback' }).click();

    await expect
      .poll(() => page.feedback.recordCalls)
      .toMatchObject([
        { kind: 'report', category: 'typo_formatting', comment: null },
      ]);
  });

  it('keeps a half-written report until the learner is back on its question', async () => {
    const page = await openTutorSession();
    await page.answer();
    await page.button('Give feedback').click();
    const form = page.screen.getByRole('dialog');
    await form.getByRole('radio', { name: 'Ambiguous wording' }).click();
    await form.getByRole('textbox').fill('The stem does not say');

    // A return opens the session's next unanswered question.
    await page.leave();
    await page.comeBack();
    await expect.element(page.screen.getByText('Second stem')).toBeVisible();
    await expect.element(form).not.toBeInTheDocument();

    await page.button('Previous').click();
    await page.button('Give feedback').click();
    await expect
      .element(form.getByRole('textbox'))
      .toHaveValue('The stem does not say');
    await form.getByRole('button', { name: 'Submit feedback' }).click();

    // It names the attempt it was started on, which a reopened answer does not.
    await expect.poll(() => page.feedback.recordCalls).toHaveLength(1);
    expect(page.feedback.recordCalls).toMatchObject([
      {
        kind: 'report',
        category: 'ambiguous_wording',
        comment: 'The stem does not say',
        questionId: first.id,
        attemptId: (await page.storedAnswer())?.id,
      },
    ]);
  });

  it('names the attempt when rating a question just answered', async () => {
    const page = await openTutorSession();
    await page.answer();

    await page.button('Mark as helpful').click();

    await expect.element(page.screen.getByText('Rating saved')).toBeVisible();
    expect(page.feedback.recordCalls).toMatchObject([
      { kind: 'rating', attemptId: (await page.storedAnswer())?.id },
    ]);
  });
});
