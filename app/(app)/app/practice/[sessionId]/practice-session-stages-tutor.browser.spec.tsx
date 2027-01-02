import { expect, it, vi } from 'vitest';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import {
  type EventKey,
  type QuietStage,
  testEveryPair,
  type WaitingStage,
  type WhenEnded,
  type WhenWaiting,
} from './practice-session-stages-table-test-helpers';
import {
  openSession,
  type Start,
  stageOnScreen,
} from './practice-session-stages-test-helpers';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

/** It has no clock, and the server ends it when a learner abandons it. */
type WhenRunning = Exclude<
  EventKey,
  'zero' | 'abandonedLook' | 'abandonedBack'
>;

const first = (start?: Start) => openSession('tutor', start);
async function chosen(start?: Start) {
  const session = await first(start);
  await session.choose();
  return session;
}
async function answered(start?: Start) {
  const session = await chosen(start);
  await session.press('Submit');
  return session;
}
async function second(start?: Start) {
  const session = await answered(start);
  await session.press('Next');
  return session;
}
async function ending(start?: Start) {
  const session = await answered(start);
  session.hold('endPracticeSession');
  await session.press('End session');
  return session;
}
async function endedElsewhere(start?: Start) {
  const session = await answered(start);
  await session.endElsewhere();
  return session;
}

/** The session runs, and a request is on its way. */
const waitingStages: Record<string, WaitingStage<WhenRunning>> = {
  'the first question loads': {
    reach: (start) => first({ ...start, hold: 'getSessionQuestion' }),
    shows: 'loading',
    reply: ['question 1'],
    replyWhileAway: ['loading', 'question 1'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'question 1'],
    back: ['loading', 'loading', 'question 1'],
    endedLook: ['loading', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    ifDone: {},
  },
  'an answer is being sent': {
    reach: async (start) => {
      const session = await chosen(start);
      session.hold('submitAnswer');
      await session.press('Submit');
      return session;
    },
    shows: 'question 1, chosen, off',
    reply: ['question 1, chosen, off, explained'],
    replyWhileAway: ['loading', 'question 2'],
    noReply: ['question 1, chosen, failed', 'question 1, chosen, failed'],
    backLater: ['loading', 'loading', 'question 2'],
    back: ['loading', 'loading', 'question 2'],
    endedLook: ['question 1, chosen, off', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    ifDone: {},
  },
  'the next question loads': {
    reach: async (start) => {
      const session = await answered(start);
      session.hold('getSessionQuestion');
      await session.press('Next');
      return session;
    },
    shows: 'question 1, loading, off',
    reply: ['question 2'],
    replyWhileAway: ['loading', 'question 2'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'question 2'],
    back: ['loading', 'loading', 'question 2'],
    endedLook: ['question 1, loading, off', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    ifDone: {},
  },
  'the session is being ended': {
    reach: ending,
    shows: 'question 1, loading, chosen, off, explained',
    reply: ['summary'],
    replyWhileAway: ['loading', 'summary'],
    noReply: [
      'question 1, chosen, off, explained, failed',
      'question 1, chosen, off, explained, failed',
    ],
    backLater: ['loading', 'loading', 'summary'],
    back: ['loading', 'summary', 'summary'],
    endedLook: ['question 1, loading, chosen, off, explained', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    // Another tab can no longer end the session then.
    ifDone: { endedLook: 'cannot happen', endedBack: 'cannot happen' },
  },
};

/** The session runs, and nothing is on its way. */
const quietStages: Record<
  string,
  QuietStage<Exclude<WhenRunning, WhenWaiting>>
> = {
  'the first question failed': {
    reach: () => first({ fail: questionActions.getSessionQuestion }),
    shows: 'failed',
    back: ['loading', 'question 1'],
    endedLook: ['failed'],
    endedBack: ['loading', 'summary'],
  },
  'a question': {
    reach: () => first(),
    shows: 'question 1',
    back: ['loading', 'question 1'],
    endedLook: ['question 1'],
    endedBack: ['loading', 'summary'],
  },
  'a question with a choice': {
    reach: chosen,
    shows: 'question 1, chosen',
    back: ['loading', 'question 1'],
    endedLook: ['question 1, chosen'],
    endedBack: ['loading', 'summary'],
  },
  'an answer was not stored': {
    reach: async () => {
      const session = await chosen();
      session.failOnce(questionActions.submitAnswer);
      await session.press('Submit');
      return session;
    },
    shows: 'question 1, chosen, failed',
    back: ['loading', 'question 1'],
    endedLook: ['question 1, chosen, failed'],
    endedBack: ['loading', 'summary'],
  },
  'an answer and its explanation': {
    reach: answered,
    shows: 'question 1, chosen, off, explained',
    back: ['loading', 'question 2'],
    endedLook: ['question 1, chosen, off, explained'],
    endedBack: ['loading', 'summary'],
  },
  'the next question failed': {
    reach: async () => {
      const session = await answered();
      session.failOnce(questionActions.getSessionQuestion);
      await session.press('Next');
      return session;
    },
    shows: 'failed',
    back: ['loading', 'question 2'],
    endedLook: ['failed'],
    endedBack: ['loading', 'summary'],
  },
  'every question is answered': {
    reach: async () => {
      const session = await second();
      await session.choose();
      await session.press('Submit');
      await session.leave();
      await session.comeBack();
      return session;
    },
    shows: 'all answered',
    back: ['loading', 'all answered'],
    endedLook: ['all answered'],
    endedBack: ['loading', 'summary'],
  },
  'the session could not be ended': {
    reach: async () => {
      const session = await answered();
      session.failOnce(practiceActions.endPracticeSession);
      await session.press('End session');
      return session;
    },
    shows: 'question 1, chosen, off, explained, failed',
    back: ['loading', 'question 2'],
    endedLook: ['question 1, chosen, off, explained, failed'],
    endedBack: ['loading', 'summary'],
  },
};

/** The session has ended, and its results are on their way. */
const endingStages: Record<string, WaitingStage<WhenEnded>> = {
  'the results load': {
    reach: async (start) => {
      const session = await endedElsewhere(start);
      session.hold('getPracticeSessionSummary');
      await session.press('Next');
      return session;
    },
    shows: 'loading',
    reply: ['summary'],
    replyWhileAway: ['loading', 'summary'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'summary'],
    back: ['loading', 'loading', 'summary'],
    ifDone: {},
  },
};

/** The session has ended, and nothing is on its way. */
const endedStages: Record<string, QuietStage<'back'>> = {
  'the results failed': {
    reach: async () => {
      const session = await endedElsewhere();
      session.failOnce(practiceActions.getPracticeSessionSummary);
      await session.press('Next');
      return session;
    },
    shows: 'failed',
    back: ['loading', 'summary'],
  },
  'the summary': {
    reach: async () => {
      const session = await answered();
      await session.press('End session');
      return session;
    },
    shows: 'summary',
    back: ['loading', 'summary'],
  },
};

testEveryPair('a tutor page', {
  ...waitingStages,
  ...quietStages,
  ...endingStages,
  ...endedStages,
});

// Only the results could show what the late reply found, and they fail.
it.each([
  // Whatever the learner does next finds the session ended.
  { question: 'is on the page', shows: 'question 2' },
  // Its question list says so at once, and then the results can be read.
  { question: 'is on its way', shows: 'summary' },
])(
  'a tutor page leaves the next visit alone when its question $question and a late reply finds the session ended',
  async ({ question, shows }) => {
    const session = await ending();
    await session.leave();
    const questionArrives = session.server.holdReply('getSessionQuestion');
    await session.comeBack();
    if (question === 'is on the page') questionArrives();
    await session.wait(1);
    await session.endElsewhere();
    session.failOnce(practiceActions.getPracticeSessionSummary);

    await session.reply();
    questionArrives();
    await session.wait(1);
    expect(session.server.takeRefusals()).toEqual([
      { request: 'endPracticeSession', code: 'CONFLICT' },
    ]);

    expect(stageOnScreen()).toBe(shows);
  },
);
