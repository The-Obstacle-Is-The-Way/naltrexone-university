import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { PracticeSessionTimingSnapshot } from '@/src/application/shared/practice-session-timing';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { useExamTimer } from './use-exam-timer';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const OPENED_AT = Date.parse('2026-05-22T12:00:00.000Z');
const DEADLINE_AT = '2026-05-22T12:30:00.000Z';

type Answer = PracticeSessionTimingSnapshot | null;

/** What the server answers at this moment. */
function timeLeft(): PracticeSessionTimingSnapshot {
  return {
    deadlineAt: DEADLINE_AT,
    remainingMs: Date.parse(DEADLINE_AT) - Date.now(),
  };
}

/** `remainingMs` comes with each question, and is null until the first one. */
function Clock(props: {
  remainingMs: number | null;
  readTiming: () => Promise<Answer>;
  onExpire: () => undefined;
  onTimeRemaining: () => void;
}) {
  const timer = useExamTimer({
    deadlineAt: props.remainingMs === null ? null : DEADLINE_AT,
    remainingMs: props.remainingMs,
    isExamActive: true,
    onExpire: props.onExpire,
    onTimeRemaining: props.onTimeRemaining,
    readTiming: props.readTiming,
  });
  return <div data-testid="seconds-left">{timer?.remainingSeconds}</div>;
}

/** The server answers each read, except where a test queues something else. */
async function openPage(
  remainingMs: number | null,
  ...first: Array<() => Promise<Answer>>
) {
  const readTiming = vi.fn(async (): Promise<Answer> => timeLeft());
  const onExpire = vi.fn(() => undefined);
  const onTimeRemaining = vi.fn();
  for (const read of first) readTiming.mockImplementationOnce(read);
  const shown = { remainingMs, mode: 'visible' as 'visible' | 'hidden' };
  // Next keeps a page the learner leaves, inside an Activity.
  const page = () => (
    <Activity mode={shown.mode}>
      <Clock
        remainingMs={shown.remainingMs}
        readTiming={readTiming}
        onExpire={onExpire}
        onTimeRemaining={onTimeRemaining}
      />
    </Activity>
  );
  const screen = await render(page());
  return {
    readTiming,
    onExpire,
    onTimeRemaining,
    show(next: Partial<typeof shown>) {
      Object.assign(shown, next);
      return screen.rerender(page());
    },
    async expectSecondsLeft(seconds: number) {
      await expect
        .element(screen.getByTestId('seconds-left'))
        .toHaveTextContent(seconds);
    },
  };
}

/** The page with its first question, which has 30 minutes left. */
function openExam(...first: Array<() => Promise<Answer>>) {
  return openPage(30 * MINUTE_MS, ...first);
}

async function noNetwork(): Promise<Answer> {
  throw new Error('The network is not back yet.');
}

/** Most browsers stop performance.now and their timers while a device sleeps. */
function sleep(ms: number) {
  vi.setSystemTime(Date.now() + ms);
}

/** On Windows performance.now runs on, and only the timers stop. */
function sleepOnWindows(ms: number) {
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + ms);
  sleep(ms);
}

function returnToPage() {
  window.dispatchEvent(new Event('focus'));
}

describe('the exam clock of a device that sleeps (BUG-407)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(OPENED_AT);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('asks every five seconds after a sleep until the server answers', async () => {
    const exam = await openExam();

    sleep(20 * MINUTE_MS);
    exam.readTiming.mockImplementation(noNetwork);
    returnToPage();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    // Once when the exam opened, once on the return, then every five seconds.
    expect(exam.readTiming).toHaveBeenCalledTimes(1 + 1 + 12);

    exam.readTiming.mockImplementation(async () => timeLeft());
    await vi.advanceTimersByTimeAsync(5 * SECOND_MS);
    await exam.expectSecondsLeft(10 * 60 - 65);
  });

  it('stops asking once the server answers, even if it cannot say the time', async () => {
    const exam = await openExam(
      async () => timeLeft(),
      async () => null,
    );

    sleep(20 * MINUTE_MS);
    returnToPage();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(exam.readTiming).toHaveBeenCalledTimes(2);
  });

  it('asks when no return event announces the end of the sleep', async () => {
    const exam = await openExam();

    sleep(20 * MINUTE_MS);
    await vi.advanceTimersByTimeAsync(SECOND_MS);

    await exam.expectSecondsLeft(599);
    expect(exam.readTiming).toHaveBeenCalledTimes(2);
  });

  it('asks again on return instead of waiting for a read from before the sleep', async () => {
    const exam = await openExam(() => new Promise(() => undefined));

    sleep(20 * MINUTE_MS);
    returnToPage();

    await exam.expectSecondsLeft(600);
    expect(exam.readTiming).toHaveBeenCalledTimes(2);
  });

  it.each([
    { question: 'the first question', showing: null },
    { question: 'another question', showing: 30 * MINUTE_MS },
  ])(
    'asks until answered when $question was loading during the sleep',
    async ({ showing }) => {
      const exam = await openPage(showing);

      sleep(20 * MINUTE_MS);
      exam.readTiming.mockImplementation(noNetwork);
      await exam.show({ remainingMs: 30 * MINUTE_MS - 1 });
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      exam.readTiming.mockImplementation(async () => timeLeft());
      await vi.advanceTimersByTimeAsync(5 * SECOND_MS);

      await exam.expectSecondsLeft(10 * 60 - 65);
    },
  );

  it.each([6 * SECOND_MS, 20 * MINUTE_MS])(
    'asks again when the answer waited out a sleep of %i ms',
    async (asleepMs) => {
      const waiting = createDeferred<Answer>();
      const exam = await openExam(() => waiting.promise);
      const answer = timeLeft();

      sleep(asleepMs);
      waiting.resolve(answer);
      await vi.advanceTimersByTimeAsync(6 * SECOND_MS);

      await exam.expectSecondsLeft(30 * 60 - asleepMs / SECOND_MS - 6);
      expect(exam.readTiming).toHaveBeenCalledTimes(2);
    },
  );

  it('asks again when the device slept while the learner was on another page', async () => {
    const exam = await openExam();
    await exam.show({ mode: 'hidden' });

    sleep(20 * MINUTE_MS);
    exam.readTiming.mockImplementationOnce(noNetwork);
    await exam.show({ mode: 'visible' });
    await vi.advanceTimersByTimeAsync(5 * SECOND_MS);

    await exam.expectSecondsLeft(595);
  });

  // Next sends a page's server actions one at a time, so reads behind one that
  // hangs would hold back the learner's next save.
  it('does not ask again while an earlier read hangs', async () => {
    const hanging = createDeferred<Answer>();
    const exam = await openExam();
    exam.readTiming.mockReturnValueOnce(hanging.promise);

    sleep(20 * MINUTE_MS);
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expect(exam.readTiming).toHaveBeenCalledTimes(2);

    hanging.reject(new Error('The connection is gone.'));
    await vi.advanceTimersByTimeAsync(SECOND_MS);
    await exam.expectSecondsLeft(10 * 60 - 121);
  });

  // Going to another page frees Next's queue, and a new question starts from
  // what the server said before the sleep.
  it.each([
    { event: 'a return to the page', next: { mode: 'visible' as const } },
    { event: 'a new question', next: { remainingMs: 30 * MINUTE_MS - 1 } },
  ])(
    'asks at once on $event, even while an earlier read hangs',
    async ({ next }) => {
      const exam = await openExam();
      sleep(20 * MINUTE_MS);
      exam.readTiming.mockReturnValueOnce(new Promise(() => undefined));
      returnToPage();
      if (next.mode) await exam.show({ mode: 'hidden' });

      await exam.show(next);

      await exam.expectSecondsLeft(600);
    },
  );

  // On Windows the two clocks still agree, and nothing else shows that the
  // answer is old.
  it('ignores an answer that is older than a read may take', async () => {
    const waiting = createDeferred<Answer>();
    const exam = await openExam(() => waiting.promise);
    const answer = timeLeft();

    sleepOnWindows(20 * MINUTE_MS);
    waiting.resolve(answer);

    await exam.expectSecondsLeft(600);
    await vi.advanceTimersByTimeAsync(SECOND_MS);
    await exam.expectSecondsLeft(599);
  });

  // The server takes the last answer for 15 seconds more, and Next sends a
  // page's server actions one at a time. A clock read sent first could hold
  // that answer back too long.
  it.each([
    {
      moment: 'the next tick',
      async wake() {
        sleep(5 * SECOND_MS);
        await vi.advanceTimersByTimeAsync(SECOND_MS);
      },
    },
    {
      moment: 'the return to the page',
      async wake() {
        sleepOnWindows(5 * SECOND_MS);
        returnToPage();
      },
    },
  ])(
    'sends the last answer without asking for the time first when $moment finds no time left',
    {
      meta: {
        ruleProof: {
          file: 'app/(app)/app/practice/[sessionId]/hooks/use-exam-timer-sleep.browser.spec.tsx',
          title:
            'sends the last answer without asking for the time first when $moment finds no time left',
        },
      },
    },
    async ({ wake }) => {
      vi.setSystemTime(Date.parse(DEADLINE_AT) - 1_500);
      const exam = await openPage(1_500);
      await vi.advanceTimersByTimeAsync(SECOND_MS);

      await wake();

      expect(exam.onExpire).toHaveBeenCalledTimes(1);
      // Only the read from when the exam opened.
      expect(exam.readTiming).toHaveBeenCalledTimes(1);
    },
  );

  // The server's word that time remains unlocks the exam, and here the page is
  // already submitting it.
  it('ignores the answer to an earlier read once time is up', async () => {
    const earlier = createDeferred<Answer>();
    const exam = await openPage(
      5 * SECOND_MS,
      () => earlier.promise,
      () => new Promise(() => undefined),
    );
    await exam.show({ remainingMs: SECOND_MS });
    await vi.advanceTimersByTimeAsync(SECOND_MS);
    expect(exam.onExpire).toHaveBeenCalledTimes(1);

    earlier.resolve({ deadlineAt: DEADLINE_AT, remainingMs: 500 });
    await vi.advanceTimersByTimeAsync(0);

    expect(exam.onTimeRemaining).not.toHaveBeenCalled();
  });

  it('uses a slow answer that arrives in the time a read may take', async () => {
    const slow = createDeferred<Answer>();
    const exam = await openExam(() => slow.promise);

    await vi.advanceTimersByTimeAsync(9 * SECOND_MS);
    slow.resolve({ deadlineAt: DEADLINE_AT, remainingMs: 15 * MINUTE_MS });

    await exam.expectSecondsLeft(15 * 60);
    expect(exam.readTiming).toHaveBeenCalledTimes(1);
  });

  it('asks nothing more when a read fails and the device did not sleep', async () => {
    const exam = await openExam(noNetwork);

    sleep(SECOND_MS); // The two clocks can also drift apart a little.
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    await exam.expectSecondsLeft(29 * 60);
    expect(exam.readTiming).toHaveBeenCalledTimes(1);
  });
});
