import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { withTimeout } from '@/lib/with-timeout';
import type { PracticeSessionTimingSnapshot } from '@/src/application/shared/practice-session-timing';
import { MS_PER_SECOND } from '@/src/domain/services';

type Timing = PracticeSessionTimingSnapshot | null;

// Pause between two reads while a device that slept waits for its network.
const AFTER_SLEEP_RETRY_MS = 5 * MS_PER_SECOND;

// A smaller gap between the two clocks is drift, not a sleep.
const SLEEP_TOLERANCE_MS = 2 * MS_PER_SECOND;

/**
 * How far the wall clock is ahead of the countdown's clock. This grows while a
 * device sleeps, because most browsers pause performance.now then (BUG-407).
 * It only says when to ask the server: a person can set the wall clock.
 */
export function wallClockLeadMs(): number {
  return Date.now() - performance.now();
}

/** Reads the exam's time from the server, one read at a time. */
export function createExamTimingReads(input: {
  readTiming: () => Promise<Timing>;
  /** The lead when the server last answered. An answer updates it. */
  knownLead: { ms: number };
  /** Takes an answer that is still good. True if it moved the countdown. */
  onAnswer: (timing: Timing) => boolean;
  /** Runs after every read that was not dropped, whether it worked or not. */
  onSettled: () => void;
}) {
  let reading: Promise<boolean> | null = null;
  let askedAt = 0;
  let droppedReads = 0;
  let unfinishedReads = 0;

  function drop() {
    droppedReads += 1;
    reading = null;
  }

  /** A read's own limit can pause in a sleep. The wall clock does not. */
  function isReadingTooOld() {
    return Date.now() - askedAt > STANDARD_READ_TIMEOUT_MS;
  }

  async function ask(): Promise<boolean> {
    const atStart = droppedReads;
    const leadWhenAsked = wallClockLeadMs();
    try {
      const answer = input.readTiming();
      unfinishedReads += 1;
      const finish = () => {
        unfinishedReads -= 1;
      };
      answer.then(finish, finish);
      const timing = await withTimeout(answer, STANDARD_READ_TIMEOUT_MS);
      if (atStart !== droppedReads || isReadingTooOld()) return false;
      input.knownLead.ms = leadWhenAsked;
      return input.onAnswer(timing);
    } catch {
      // A failed read keeps the last server sample; finalization still checks
      // the server cutoff. After a sleep, isDue asks for another.
      return false;
    } finally {
      if (atStart === droppedReads) {
        reading = null;
        input.onSettled();
      }
    }
  }

  return {
    /** Ignore the read in flight, if there is one, and let a new one start. */
    drop,

    /** True when the answer moved the countdown. Joins a read in flight. */
    read(): Promise<boolean> {
      if (reading && isReadingTooOld()) drop();
      if (reading) return reading;
      askedAt = Date.now();
      reading = ask();
      return reading;
    },

    /**
     * Whether the device has slept since the server last answered. The first
     * read after a sleep often finds no network, so this asks again until the
     * server answers. A read can hang past its time limit, and Next sends a
     * page's server actions one at a time: more reads behind that one would
     * hold back the learner's next save.
     */
    isDue(): boolean {
      return (
        wallClockLeadMs() - input.knownLead.ms > SLEEP_TOLERANCE_MS &&
        unfinishedReads === 0 &&
        Date.now() - askedAt >= AFTER_SLEEP_RETRY_MS
      );
    },
  };
}
