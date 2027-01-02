import { Activity, type ReactNode, useState } from 'react';
import { expect, vi } from 'vitest';
import {
  discardPracticeSession,
  endPracticeSession,
  finalizeExamAnswers,
} from '@/src/adapters/controllers/practice-controller';
import {
  EXAM_FINAL_DRAFT_FLUSH_GRACE_MS,
  EXAM_SECONDS_PER_QUESTION,
  MS_PER_SECOND,
} from '@/src/domain/services';
import { createPracticeSession, createUser } from '@/src/domain/test-helpers';
import type { PracticeMode } from '@/src/domain/value-objects';
import { advanceClockTo } from '@/tests/test-helpers/advance-clock-to';
import {
  connectPageTo,
  createInMemoryServer,
} from '../../shared/in-memory-server-test-helpers';
import {
  openPage,
  questionWithStem,
} from '../../shared/learner-page-test-helpers';
import {
  navigateAsNextDoes,
  nextTurn,
} from '../../shared/page-shell-test-helpers';
import { STANDARD_MUTATION_TIMEOUT_MS } from '../../shared/timeout-tiers';
import PracticeSessionPageClient from './practice-session-page-client';

type Server = ReturnType<typeof createInMemoryServer>;
type HeldRequest = Parameters<Server['hold']>[0];

const questions = ['First stem', 'Second stem'].map(questionWithStem);
const TIME_LIMIT_MS =
  questions.length * EXAM_SECONDS_PER_QUESTION * MS_PER_SECOND;

let setHasLeft: (hasLeft: boolean) => void = () => undefined;

/** Next keeps a page that the learner leaves, in a hidden Activity. */
function KeptPage({ children }: { children: ReactNode }) {
  const [isHidden, setIsHidden] = useState(false);
  setHasLeft = setIsHidden;
  return <Activity mode={isHidden ? 'hidden' : 'visible'}>{children}</Activity>;
}

/** This request fails once before it reaches the server. */
function failOnce(action: (input: never) => Promise<unknown>) {
  vi.mocked(action).mockRejectedValueOnce(new Error('offline'));
}

export type Start = {
  /** Less than the page waits for a reply, when time is what runs out. */
  secondsLeft?: number;
  /** The server does a held request at once, so only its reply is late. */
  isDoneAtOnce?: boolean;
  /** Every question has a saved choice. */
  isAnswered?: boolean;
  hold?: HeldRequest;
  fail?: Parameters<typeof failOnce>[0];
};

/**
 * Opens a session of two questions, with what can happen to it. The server's
 * rules are its own, and its data is in memory. The clock must be faked.
 */
export async function openSession(
  mode: PracticeMode,
  {
    secondsLeft = TIME_LIMIT_MS / MS_PER_SECOND,
    isDoneAtOnce = false,
    isAnswered = false,
    hold,
    fail,
  }: Start = {},
) {
  const user = createUser({ id: crypto.randomUUID() });
  const timeIsUpAt = Date.now() + secondsLeft * MS_PER_SECOND;
  const session = createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode,
    questionIds: questions.map(({ id }) => id),
    questionStates: questions.map(({ id, revisionId, choices }) => ({
      questionId: id,
      questionRevisionId: revisionId,
      markedForReview: false,
      latestSelectedChoiceId: null,
      latestIsCorrect: null,
      latestAnsweredAt: null,
      draftSelectedChoiceId: isAnswered ? (choices[0]?.id ?? null) : null,
    })),
    startedAt: new Date(timeIsUpAt - TIME_LIMIT_MS),
  });
  const server = createInMemoryServer({ user, questions, sessions: [session] });
  connectPageTo(server);
  /** The replies that are held back, the oldest first. */
  const heldReplies: (() => void)[] = [];
  function holdBack(...requests: HeldRequest[]) {
    const replies = requests.map(isDoneAtOnce ? server.holdReply : server.hold);
    heldReplies.push(() => {
      for (const comes of replies) comes();
    });
  }
  if (hold) holdBack(hold);
  if (fail) failOnce(fail);

  /**
   * Lets what the page has asked for arrive, and what follows from that. Until
   * a few turns of the browser in a row have changed nothing.
   */
  async function settle() {
    let seen = '';
    for (let quietTurns = 0; quietTurns < 4; ) {
      await nextTurn();
      const now = `${server.received.length} ${document.body.textContent}`;
      quietTurns = now === seen ? quietTurns + 1 : 0;
      seen = now;
    }
  }

  const { screen, rightChoice } = await openPage(
    <KeptPage>
      <PracticeSessionPageClient sessionId={session.id} />
    </KeptPage>,
  );
  await settle();

  let hasChosen = false;
  let isOverElsewhere = false;
  async function elsewhere(
    request:
      | typeof finalizeExamAnswers
      | typeof endPracticeSession
      | typeof discardPracticeSession,
  ) {
    const reply = await request(
      { sessionId: session.id, idempotencyKey: crypto.randomUUID() },
      server.controllers.createPracticeControllerDeps(),
    );
    expect(reply).toMatchObject({ ok: true });
    isOverElsewhere = true;
  }

  return {
    server,
    /** Presses these buttons one after the other. */
    async press(...names: (string | RegExp)[]) {
      for (const name of names) {
        const button = screen.getByRole('button', { name }).first();
        await expect.element(button).toBeEnabled();
        button
          .element()
          .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await settle();
      }
    },
    async choose() {
      rightChoice
        .element()
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await settle();
      hasChosen = true;
    },
    /**
     * Whether the learner's choice in an exam is stored, or still on the page.
     * It can be lost only if another tab ends the exam first, or if the time
     * has been up for too long when it reaches the server (R7).
     */
    async isChoiceKept(): Promise<boolean> {
      if (mode !== 'exam' || !hasChosen || isOverElsewhere) return true;
      if (Date.now() > timeIsUpAt + EXAM_FINAL_DRAFT_FLUSH_GRACE_MS)
        return true;
      if (/^question 1, .*chosen/.test(stageOnScreen())) return true;
      const stored = await server.sessions.findByIdAndUserId(
        session.id,
        user.id,
      );
      const answer = stored?.questionStates[0];
      const choiceId =
        answer?.latestSelectedChoiceId ?? answer?.draftSelectedChoiceId;
      return choiceId === questions[0]?.choices[0]?.id;
    },
    /** Whether the server has ended this session, or has no trace of it. */
    async isOver(): Promise<boolean> {
      const stored = await server.sessions.findByIdAndUserId(
        session.id,
        user.id,
      );
      return !stored || stored.endedAt !== null;
    },
    /** From now on these requests stay on their way, until their `reply`. */
    hold: holdBack,
    failOnce,
    isWaiting: () => heldReplies.length > 0,
    /** Lets a held reply come. */
    async reply(which: 'oldest' | 'newest' = 'oldest') {
      (which === 'oldest' ? heldReplies.shift() : heldReplies.pop())?.();
      await settle();
    },
    /** Until the page gives up, and has asked again if it does that itself. */
    async waitInVain() {
      await vi.advanceTimersByTimeAsync(STANDARD_MUTATION_TIMEOUT_MS);
      await settle();
      await vi.advanceTimersByTimeAsync(2 * MS_PER_SECOND);
      await settle();
    },
    async wait(seconds: number) {
      await vi.advanceTimersByTimeAsync(seconds * MS_PER_SECOND);
      await settle();
    },
    async runOutOfTime() {
      await advanceClockTo(timeIsUpAt + MS_PER_SECOND);
      await settle();
    },
    async leave() {
      navigateAsNextDoes(() => setHasLeft(true));
      await settle();
    },
    async comeBack() {
      navigateAsNextDoes(() => setHasLeft(false));
      await settle();
    },
    /** What the browser says when they open this tab again. */
    async lookAgain() {
      window.dispatchEvent(new Event('focus'));
      await settle();
    },
    endElsewhere: () =>
      elsewhere(mode === 'exam' ? finalizeExamAnswers : endPracticeSession),
    abandonElsewhere: () => elsewhere(discardPracticeSession),
  };
}

export type OpenSession = Awaited<ReturnType<typeof openSession>>;

const isShown = (element: Element) => element.checkVisibility();

/** The names of the buttons and links that the learner can use. */
export function offeredOnScreen(): string[] {
  return [...document.querySelectorAll('button:enabled, a')]
    .filter(isShown)
    .map((element) => element.textContent);
}

/** The stage that the page is in, as far as a learner can tell. */
export function stageOnScreen(): string {
  const text = document.body.textContent;
  const shows = (words: string) => text.includes(words);
  const offers = (name: string) => offeredOnScreen().includes(name);
  const hasError = [...document.querySelectorAll('[role=alert]')].some(isShown);

  if (shows('Practice session not found'))
    return offeredOnScreen().join() === 'Return to dashboard'
      ? 'gone'
      : 'gone, but offers more';
  if (shows('Session Summary')) return 'summary';
  if (shows('Exam complete')) return 'answers';
  if (offers('Retry review')) return 'answers failed';
  if (shows('Time is up')) return 'time is up';
  if (shows('Submitting…')) return 'submitting';
  if (shows('Loading review')) return 'review loading';
  if (document.querySelector('h1')?.textContent === 'Review & Submit')
    return hasError ? 'submission failed' : 'review';
  if (offers('Submit exam')) return 'review failed';

  if (shows('No more questions found')) return 'all answered';

  const isLoading = shows('Loading question');
  const index = questions.findIndex(({ stemMd }) => shows(stemMd));
  if (index === -1)
    return isLoading ? 'loading' : offers('Try again') ? 'failed' : 'blank';
  const choices = [...document.querySelectorAll('input')].filter(
    ({ type }) => type === 'radio',
  );
  const chosen = choices.find(({ checked }) => checked);
  // `openPage`'s right choice is the only one that the learner ever makes.
  const isTheirs = chosen?.labels?.[0]?.textContent.includes('Naltrexone');
  return [
    `question ${index + 1}`,
    isLoading && 'loading',
    chosen && (isTheirs ? 'chosen' : 'another choice'),
    choices.every(({ disabled }) => disabled) && 'off',
    offers('Unmark review') && 'marked',
    shows('Why:') && 'explained',
    hasError && 'failed',
  ]
    .filter(Boolean)
    .join(', ');
}
