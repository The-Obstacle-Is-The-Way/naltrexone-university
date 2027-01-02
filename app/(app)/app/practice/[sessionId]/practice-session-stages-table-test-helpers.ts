import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type OpenSession,
  type Start,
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

type Outcomes<TEvent extends EventKey> = {
  /** Takes a learner there. */
  reach: (start?: Start) => Promise<OpenSession>;
  shows: string;
} & Record<TEvent, Outcome>;

const CANNOT_HAPPEN = 'cannot happen';

/** Nothing is on its way, so every event finds the server up to date. */
export type QuietStage<TEvent extends EventKey> = Outcomes<TEvent>;

/** A request is on its way, or its reply is. */
export type WaitingStage<TEvent extends EventKey> = Outcomes<TEvent> & {
  /**
   * The same, when the server has done the request already, and only its reply
   * is on its way. Such a reply knows nothing of the event. An event that is
   * not listed has the same outcome as above.
   */
  ifDone:
    | typeof CANNOT_HAPPEN
    | Partial<Record<TEvent, Outcome | typeof CANNOT_HAPPEN>>;
};

type Stage = Pick<Outcomes<never>, 'reach' | 'shows'> &
  Partial<Record<EventKey, Outcome>> &
  Partial<Pick<WaitingStage<EventKey>, 'ifDone'>>;

/** What to expect if only the reply is late. Null if that cannot happen. */
function outcomeIfDone(stage: Stage, event: EventKey): Outcome | null {
  // Nothing comes between the request and its reply.
  if (!stage.ifDone || event === 'reply') return null;
  const other =
    stage.ifDone === CANNOT_HAPPEN ? CANNOT_HAPPEN : stage.ifDone[event];
  return other === CANNOT_HAPPEN ? null : (other ?? stage[event] ?? null);
}

/**
 * Each event in each stage, and what the learner sees then. When two replies
 * are on their way, the page must end up in the same stage in either order.
 */
export function testEveryPair(page: string, stages: Record<string, Stage>) {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  function testPair(
    stage: Stage,
    key: EventKey,
    name: string,
    [then, ...afterEachReply]: Outcome,
    start?: Start,
  ) {
    const [, happens] = events[key];
    async function arrive() {
      const session = await stage.reach({
        ...start,
        ...(key === 'zero' && { secondsLeft: SECONDS_LEFT }),
      });
      await expect.poll(stageOnScreen).toBe(stage.shows);
      await happens(session);
      return session;
    }

    it(name, async () => {
      const session = await arrive();
      await expect.poll(stageOnScreen).toBe(then);
      for (const shown of afterEachReply) {
        await session.reply();
        await expect.poll(stageOnScreen).toBe(shown);
      }
      expect(session.isWaiting()).toBe(false);
      await expectNothingLost(session);
    });

    // Once the page has given up on a request, the order decides what the
    // server has stored when it answers the next one.
    if (key === 'backLater' || afterEachReply.length < 2) return;
    it(`${name}, with the replies in reverse`, async () => {
      const session = await arrive();
      while (session.isWaiting()) await session.reply('newest');
      await expect.poll(stageOnScreen).toBe(afterEachReply.at(-1));
      await expectNothingLost(session);
    });
  }

  describe.each(Object.entries(stages))(`${page}, when %s`, (_, stage) => {
    for (const key of Object.keys(events) as EventKey[]) {
      const [event] = events[key];
      const outcome = stage[key];
      if (outcome) testPair(stage, key, `and ${event}`, outcome);
      const ifDone = outcomeIfDone(stage, key);
      if (ifDone)
        testPair(stage, key, `done, and ${event}`, ifDone, {
          isDoneAtOnce: true,
        });
    }
  });
}

async function expectNothingLost(session: OpenSession) {
  expect(await session.isChoiceKept()).toBe(true);

  // If the server refused anything, the session must be over by now.
  const { server } = session;
  const refusals = server.refusals.length > 0 ? server.takeRefusals() : [];
  const expected = (await session.isOver()) ? ['NOT_FOUND', 'CONFLICT'] : [];
  expect(refusals.filter(({ code }) => !expected.includes(code))).toEqual([]);
}
