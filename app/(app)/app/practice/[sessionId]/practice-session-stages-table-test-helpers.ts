import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type OpenSession,
  stageOnScreen,
} from './practice-session-stages-test-helpers';

/** Less than the page waits for a reply, so that time is what runs out. */
export const SECONDS_LEFT = 8;

type Event = (session: OpenSession) => Promise<void>;

/** What the page asks for when a learner comes back takes a moment too. */
const comeBack: Event = async (session) => {
  session.hold('getSessionQuestion', 'getPracticeSessionReview');
  await session.comeBack();
};
const leaveAndComeBack: Event = async (session) => {
  await session.leave();
  await comeBack(session);
};
const endElsewhere: Event = (session) => session.endElsewhere();
const abandonElsewhere: Event = (session) => session.abandonElsewhere();
const lookAgain: Event = (session) => session.lookAgain();
const inTurn =
  (...steps: Event[]): Event =>
  async (session) => {
    for (const step of steps) await step(session);
  };

const events = {
  // While a request is on its way.
  reply: ['the reply comes', (session) => session.reply()],
  replyWhileAway: [
    'the reply comes while the learner is on another page',
    async (session) => {
      await session.leave();
      await session.reply();
      await comeBack(session);
    },
  ],
  noReply: ['no reply comes', (session) => session.waitInVain()],
  // The page gives up on that request, but not yet on what it asked for when
  // the learner came back.
  backLater: [
    'the learner leaves and comes back, and no reply comes',
    async (session) => {
      await session.leave();
      await session.wait(9);
      await comeBack(session);
      await session.wait(7);
    },
  ],
  // At any time.
  back: ['the learner leaves and comes back', leaveAndComeBack],
  // While the session runs.
  zero: [
    'time runs out',
    async (session) => {
      session.hold('submitExpiredExam');
      await session.runOutOfTime();
    },
  ],
  endedLook: [
    'another tab ends the session, and the learner looks here again',
    inTurn(endElsewhere, lookAgain),
  ],
  endedBack: [
    'another tab ends the session, and the learner comes back to this page',
    inTurn(endElsewhere, leaveAndComeBack),
  ],
  abandonedLook: [
    'another tab abandons the session, and the learner looks here again',
    inTurn(abandonElsewhere, lookAgain),
  ],
  abandonedBack: [
    'another tab abandons the session, and the learner comes back to this page',
    inTurn(abandonElsewhere, leaveAndComeBack),
  ],
} satisfies Record<string, [name: string, happens: Event]>;

export type EventKey = keyof typeof events;
export type WhenWaiting = 'reply' | 'replyWhileAway' | 'noReply' | 'backLater';
export type WhenEnded = WhenWaiting | 'back';

/**
 * What the page shows then, and after each reply that is still on its way, in
 * the order of the requests. A late reply that changes nothing is listed too.
 */
export type Outcome = [then: string, ...afterEachReply: string[]];

/** What the page should show, and does not yet. */
type NotYet = { notYet: Outcome };
export const notYet = (...outcome: Outcome): NotYet => ({ notYet: outcome });

export type Stage<TEvent extends EventKey> = {
  /** Takes a learner there. The clock starts with this many seconds. */
  reach: (start?: { secondsLeft: number }) => Promise<OpenSession>;
  shows: string;
} & Record<TEvent, Outcome | NotYet>;

type Stages = Record<
  string,
  Pick<Stage<never>, 'reach' | 'shows'> &
    Partial<Record<EventKey, Outcome | NotYet>>
>;

/**
 * Each event in each stage, and what the learner sees then. When two replies
 * are on their way, the page must end up in the same stage in either order.
 */
export function testEveryPair(page: string, stages: Stages): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  describe.each(Object.entries(stages))(`${page}, when %s`, (_, stage) => {
    for (const [key, [event, happens]] of Object.entries(events)) {
      const expected = stage[key as EventKey];
      if (!expected) continue;
      const isRight = Array.isArray(expected);
      const [then, ...afterEachReply] = isRight ? expected : expected.notYet;

      async function arrive() {
        const session = await stage.reach(
          key === 'zero' ? { secondsLeft: SECONDS_LEFT } : undefined,
        );
        await expect.poll(stageOnScreen).toBe(stage.shows);
        await happens(session);
        return session;
      }

      (isRight ? it : it.fails)(`and ${event}`, async () => {
        const session = await arrive();
        await expect.poll(stageOnScreen).toBe(then);
        for (const shown of afterEachReply) {
          await session.reply();
          await expect.poll(stageOnScreen).toBe(shown);
        }
        expect(session.isWaiting()).toBe(false);
        expectOnlyRefusalsOfAnEnd(session);
      });

      // Once the page has given up on a request, the order decides what the
      // server has stored when it answers the next one.
      const hasOneEnd = isRight && key !== 'backLater';
      if (!hasOneEnd || afterEachReply.length < 2) continue;
      it(`and ${event}, with the replies in reverse`, async () => {
        const session = await arrive();
        while (session.isWaiting()) await session.reply('newest');
        await expect.poll(stageOnScreen).toBe(afterEachReply.at(-1));
        expectOnlyRefusalsOfAnEnd(session);
      });
    }
  });
}

/** The server refuses a session that has ended, and nothing else. */
function expectOnlyRefusalsOfAnEnd({ server }: OpenSession) {
  const codes = new Set(server.refusals.map(({ code }) => code));
  if (codes.size > 0) server.takeRefusals();
  codes.delete('NOT_FOUND');
  codes.delete('CONFLICT');
  expect([...codes]).toEqual([]);
}
