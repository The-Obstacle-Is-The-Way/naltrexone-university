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

function Clock(props: { readTiming: () => Promise<Answer> }) {
  const timer = useExamTimer({
    deadlineAt: DEADLINE_AT,
    remainingMs: Date.parse(DEADLINE_AT) - OPENED_AT,
    isExamActive: true,
    onExpire: () => undefined,
    readTiming: props.readTiming,
  });
  return <div data-testid="seconds-left">{timer?.remainingSeconds}</div>;
}

/** The server answers each read, except where a test queues something else. */
async function openExam(...first: Array<() => Promise<Answer>>) {
  const readTiming = vi.fn(async (): Promise<Answer> => timeLeft());
  for (const read of first) readTiming.mockImplementationOnce(read);
  const screen = await render(<Clock readTiming={readTiming} />);
  return {
    readTiming,
    async expectSecondsLeft(seconds: number) {
      await expect
        .element(screen.getByTestId('seconds-left'))
        .toHaveTextContent(seconds);
    },
  };
}

async function noNetwork(): Promise<Answer> {
  throw new Error('The network is not back yet.');
}

/** Most browsers stop performance.now and their timers while a device sleeps. */
function sleep(ms: number) {
  vi.setSystemTime(Date.now() + ms);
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

  // As on Windows, where performance.now runs on during a sleep.
  it('ignores an answer that is older than a read may take', async () => {
    const waiting = createDeferred<Answer>();
    const exam = await openExam(() => waiting.promise);
    const answer = timeLeft();

    await vi.advanceTimersByTimeAsync(20 * MINUTE_MS);
    waiting.resolve(answer);

    await exam.expectSecondsLeft(600);
    await vi.advanceTimersByTimeAsync(SECOND_MS);
    await exam.expectSecondsLeft(599);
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

    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    await exam.expectSecondsLeft(29 * 60);
    expect(exam.readTiming).toHaveBeenCalledTimes(1);
  });
});
