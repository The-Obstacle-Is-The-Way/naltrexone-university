import { vi } from 'vitest';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import {
  type EventKey,
  notYet,
  type Stage,
  testEveryPair,
  type WhenEnded,
  type WhenWaiting,
} from './practice-session-stages-table-test-helpers';
import { openSession } from './practice-session-stages-test-helpers';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

/** It has no clock, and the server ends it when a learner abandons it. */
type WhenRunning = Exclude<
  EventKey,
  'zero' | 'abandonedLook' | 'abandonedBack'
>;

const first = (start?: object) => openSession('tutor', start);
async function chosen() {
  const session = await first();
  await session.choose();
  return session;
}
async function answered() {
  const session = await chosen();
  await session.press('Submit');
  return session;
}
async function second() {
  const session = await answered();
  await session.press('Next');
  return session;
}
async function endedElsewhere() {
  const session = await answered();
  await session.endElsewhere();
  return session;
}

/** The session runs, and a request is on its way. */
const waitingStages: Record<string, Stage<WhenRunning>> = {
  'the first question loads': {
    reach: () => first({ hold: 'getSessionQuestion' }),
    shows: 'loading',
    reply: ['question 1'],
    replyWhileAway: ['loading', 'question 1'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'question 1'],
    back: ['loading', 'loading', 'question 1'],
    endedLook: ['loading', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
  },
  'an answer is being sent': {
    reach: async () => {
      const session = await chosen();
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
  },
  'the next question loads': {
    reach: async () => {
      const session = await answered();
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
  },
  'the session is being ended': {
    reach: async () => {
      const session = await answered();
      session.hold('endPracticeSession');
      await session.press('End session');
      return session;
    },
    shows: 'question 1, loading, chosen, off, explained',
    reply: ['summary'],
    replyWhileAway: ['loading', 'summary'],
    noReply: [
      'question 1, chosen, off, explained, failed',
      'question 1, chosen, off, explained, failed',
    ],
    backLater: notYet('loading', 'loading', 'summary'),
    back: ['loading', 'summary', 'summary'],
    endedLook: ['question 1, loading, chosen, off, explained', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
  },
};

/** The session runs, and nothing is on its way. */
const quietStages: Record<string, Stage<Exclude<WhenRunning, WhenWaiting>>> = {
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
const endingStages: Record<string, Stage<WhenEnded>> = {
  'the results load': {
    reach: async () => {
      const session = await endedElsewhere();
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
  },
};

/** The session has ended, and nothing is on its way. */
const endedStages: Record<string, Stage<'back'>> = {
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
