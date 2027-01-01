'use client';

import { useEffect, useRef, useState } from 'react';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { withTimeout } from '@/lib/with-timeout';
import type { PracticeSessionTimingSnapshot } from '@/src/application/shared/practice-session-timing';
import { MS_PER_SECOND } from '@/src/domain/services';

export type ExamTimerState = {
  remainingSeconds: number;
  isExpired: boolean;
  milestoneAnnouncement: string | null;
};

export type UseExamTimerInput = {
  deadlineAt: string | null;
  remainingMs: number | null;
  serverExpired?: boolean;
  /** Null if this exam has no clock any more. Throws if the server did not say. */
  readTiming: () => Promise<PracticeSessionTimingSnapshot | null>;
  isExamActive: boolean;
  onTimeRemaining?: () => void;
  onExpire: () => boolean | undefined | Promise<boolean | undefined>;
};

const EXAM_TIMER_MILESTONES = [
  { seconds: 300, announcement: '5 minutes remaining' },
  { seconds: 60, announcement: '1 minute remaining' },
  { seconds: 30, announcement: '30 seconds remaining' },
] as const;

// Pause after a failed timing read or repeated failures at a confirmed zero.
const RETRY_PAUSE_MS = 5_000;

// A smaller gap between the two clocks is drift, not a sleep.
const SLEEP_TOLERANCE_MS = 2 * MS_PER_SECOND;

/**
 * How far the wall clock is ahead of the countdown's clock. This grows while a
 * device sleeps, because most browsers pause performance.now then (BUG-407).
 * It only says when to ask the server: a person can set the wall clock.
 */
function wallClockLeadMs(): number {
  return Date.now() - performance.now();
}

function getCrossedMilestoneAnnouncement(
  previousRemainingSeconds: number | null,
  remainingSeconds: number,
): string | null {
  if (previousRemainingSeconds === null || remainingSeconds === 0) {
    return null;
  }

  let crossedMilestone: (typeof EXAM_TIMER_MILESTONES)[number] | null = null;
  for (const milestone of EXAM_TIMER_MILESTONES) {
    if (
      previousRemainingSeconds > milestone.seconds &&
      milestone.seconds >= remainingSeconds
    ) {
      if (
        crossedMilestone === null ||
        milestone.seconds < crossedMilestone.seconds
      ) {
        crossedMilestone = milestone;
      }
    }
  }

  return crossedMilestone?.announcement ?? null;
}

function computeState(
  remainingMs: number | null,
  previousRemainingSeconds: number | null = null,
): ExamTimerState | null {
  if (remainingMs === null) return null;
  const remainingSeconds = Math.max(0, Math.ceil(remainingMs / MS_PER_SECOND));
  return {
    remainingSeconds,
    isExpired: remainingSeconds === 0,
    milestoneAnnouncement: getCrossedMilestoneAnnouncement(
      previousRemainingSeconds,
      remainingSeconds,
    ),
  };
}

/**
 * Milestone announcements are only meaningful while the tab is visible. A
 * throttled background tick must neither announce nor advance the baseline,
 * or it consumes the crossing before the user can hear it; the baseline
 * stays frozen at the last visible value so the return-to-visible update
 * announces the lowest crossed milestone. A deadline change always discards
 * the old baseline — it belongs to a different countdown.
 */
export function deriveMilestoneBaseline(input: {
  isDocumentHidden: boolean;
  isSameDeadline: boolean;
  previousBaseline: number | null;
}): number | null {
  return !input.isDocumentHidden && input.isSameDeadline
    ? input.previousBaseline
    : null;
}

export function deriveNextMilestoneBaseline(input: {
  isDocumentHidden: boolean;
  isSameDeadline: boolean;
  previousBaseline: number | null;
  nextRemainingSeconds: number | null;
}): number | null {
  if (!input.isDocumentHidden) return input.nextRemainingSeconds;
  return input.isSameDeadline ? input.previousBaseline : null;
}

/**
 * Tab return fires visibilitychange and window focus back-to-back; the second
 * call sees no crossing because the first consumed the baseline. Keep the
 * announcement while the countdown has not advanced so the live region is not
 * wiped before assistive tech announces it — but never across a deadline
 * change, whose countdown it never belonged to.
 */
export function mergeMilestoneAnnouncement(input: {
  previous: ExamTimerState | null;
  next: ExamTimerState | null;
  isSameDeadline: boolean;
}): ExamTimerState | null {
  if (
    input.next !== null &&
    input.previous !== null &&
    input.isSameDeadline &&
    input.next.milestoneAnnouncement === null &&
    input.next.remainingSeconds === input.previous.remainingSeconds
  ) {
    return {
      ...input.next,
      milestoneAnnouncement: input.previous.milestoneAnnouncement,
    };
  }
  return input.next;
}

export function useExamTimer(input: UseExamTimerInput): ExamTimerState | null {
  const callbacksRef = useRef(input);
  const expireNowRef = useRef<(() => void) | null>(null);
  const previousDeadlineRef = useRef<string | null>(null);
  const firedDeadlineRef = useRef<string | null>(null);
  const previousRemainingSecondsRef = useRef<number | null>(null);
  // Next keeps a page the learner leaves. The exam's clock runs on, so a
  // return resumes this countdown instead of restarting it from its sample.
  const countdownRef = useRef<{
    deadlineAt: string;
    sampleMs: number;
    expiresAt: number;
  } | null>(null);
  // The wall clock's lead when the page opened, and since then when the server
  // last answered. If the device has slept in between, the lead has grown.
  const knownLeadRef = useRef<{ ms: number } | null>(null);
  const deadlineAt = input.isExamActive ? input.deadlineAt : null;
  const remainingMs = input.remainingMs;
  const [state, setState] = useState<ExamTimerState | null>(() =>
    computeState(deadlineAt === null ? null : remainingMs),
  );

  useEffect(() => {
    callbacksRef.current = input;
  }, [input]);

  useEffect(() => {
    knownLeadRef.current ??= { ms: wallClockLeadMs() };
    const knownLead = knownLeadRef.current;
    if (deadlineAt === null || remainingMs === null) return;
    let active = true;
    const previous = countdownRef.current;
    const countdown =
      previous?.deadlineAt === deadlineAt && previous.sampleMs === remainingMs
        ? previous
        : {
            deadlineAt,
            sampleMs: remainingMs,
            expiresAt: performance.now() + remainingMs,
          };
    countdownRef.current = countdown;
    if (callbacksRef.current.serverExpired)
      countdown.expiresAt = performance.now();
    let reading: Promise<boolean> | null = null;
    let askedAt = 0;
    let droppedReads = 0;
    let unfinishedReads = 0;
    let quickRetryAvailable = true;
    let retryPending = false;
    let retryTimeoutId: number | undefined;

    /** Ignore the read in flight, if there is one, and let a new one start. */
    function dropReading() {
      droppedReads += 1;
      reading = null;
    }

    /** A read's own limit can pause in a sleep. The wall clock does not. */
    function isReadingTooOld() {
      return Date.now() - askedAt > STANDARD_READ_TIMEOUT_MS;
    }

    function releaseExpiry() {
      window.clearTimeout(retryTimeoutId);
      retryPending = false;
      if (firedDeadlineRef.current === deadlineAt)
        firedDeadlineRef.current = null;
    }

    function update(allowExpiry = true) {
      if (!active) return;
      const isDocumentHidden = document.visibilityState === 'hidden';
      const isSameDeadline = previousDeadlineRef.current === deadlineAt;
      const previousBaseline = previousRemainingSecondsRef.current;
      const nextState = computeState(
        Math.max(0, countdown.expiresAt - performance.now()),
        deriveMilestoneBaseline({
          isDocumentHidden,
          isSameDeadline,
          previousBaseline,
        }),
      );
      previousDeadlineRef.current = deadlineAt;
      previousRemainingSecondsRef.current = deriveNextMilestoneBaseline({
        isDocumentHidden,
        isSameDeadline,
        previousBaseline,
        nextRemainingSeconds: nextState?.remainingSeconds ?? null,
      });
      setState((previous) =>
        mergeMilestoneAnnouncement({
          previous,
          next: nextState,
          isSameDeadline,
        }),
      );
      if (
        !allowExpiry ||
        !nextState?.isExpired ||
        firedDeadlineRef.current === deadlineAt
      )
        return;
      firedDeadlineRef.current = deadlineAt;
      // A read started before zero cannot reopen the exam or delay the
      // fresh sample needed if the server refuses this attempt.
      dropReading();
      void (async () => {
        try {
          const handled = await callbacksRef.current.onExpire();
          if (handled !== false || firedDeadlineRef.current !== deadlineAt)
            return;
          // A new sample may replace this effect during the failed request.
          if (!active) {
            releaseExpiry();
            return;
          }
          retryPending = true;
          const refreshed = await resync();
          if (!active || !retryPending) return;
          // Allow one quick retry inside the grace period. A server still
          // reporting zero must not start a submission on every tick.
          if (refreshed && quickRetryAvailable) {
            quickRetryAvailable = false;
            releaseExpiry();
            return;
          }
          retryTimeoutId = window.setTimeout(releaseExpiry, RETRY_PAUSE_MS);
        } catch {
          // onExpire reports its own failures; retry on the next tick.
          releaseExpiry();
        }
      })();
    }

    /** True when a server sample for this deadline moved the countdown. */
    function resync(): Promise<boolean> {
      // Focus must not release the frozen draft during submission.
      if (firedDeadlineRef.current === deadlineAt && !retryPending)
        return Promise.resolve(false);
      if (reading && isReadingTooOld()) dropReading();
      if (reading) return reading;
      const atStart = droppedReads;
      const leadWhenAsked = wallClockLeadMs();
      askedAt = Date.now();
      reading = (async () => {
        try {
          const answer = callbacksRef.current.readTiming();
          unfinishedReads += 1;
          const finish = () => {
            unfinishedReads -= 1;
          };
          answer.then(finish, finish);
          const timing = await withTimeout(answer, STANDARD_READ_TIMEOUT_MS);
          if (!active || atStart !== droppedReads || isReadingTooOld())
            return false;
          knownLead.ms = leadWhenAsked;
          if (timing?.deadlineAt !== deadlineAt || timing.remainingMs === null)
            return false;
          countdown.expiresAt = performance.now() + timing.remainingMs;
          if (timing.remainingMs > 0) {
            quickRetryAvailable = true;
            if (retryPending) releaseExpiry();
            callbacksRef.current.onTimeRemaining?.();
          }
          return true;
        } catch {
          // A failed refresh keeps the last server sample; finalization still
          // checks the server cutoff. After a sleep, tick asks again.
          return false;
        } finally {
          if (atStart === droppedReads) {
            reading = null;
            if (active) update(false);
          }
        }
      })();
      return reading;
    }

    /**
     * The first read after a sleep often finds no network, so ask until the
     * server answers. A read can hang past its time limit, and Next sends a
     * page's server actions one at a time: more reads behind that one would
     * hold back the learner's next save.
     */
    function tick() {
      const sleptMs = wallClockLeadMs() - knownLead.ms;
      if (
        sleptMs > SLEEP_TOLERANCE_MS &&
        unfinishedReads === 0 &&
        Date.now() - askedAt >= RETRY_PAUSE_MS
      )
        void resync().then(() => update());
      update();
    }

    function onReturn() {
      if (document.visibilityState !== 'hidden')
        void resync().then(() => update());
    }

    // Refresh on activation too: a return from the review stage may have an
    // older question payload, and performance.now can pause during sleep.
    // At zero send the draft first. A timing action queued ahead of it can
    // consume the grace period, and a refusal already triggers a fresh read.
    expireNowRef.current = () => {
      countdown.expiresAt = performance.now();
      update();
    };
    if (countdown.expiresAt > performance.now())
      void resync().then(() => update());
    update();
    const intervalId = window.setInterval(tick, MS_PER_SECOND);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      active = false;
      expireNowRef.current = null;
      window.clearInterval(intervalId);
      window.clearTimeout(retryTimeoutId);
      // A replacement countdown owns retries once the submission has failed.
      if (retryPending) releaseExpiry();
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [deadlineAt, remainingMs]);

  // A save can report expiry before the next tick. Force zero once, so a
  // correction can clear the cutoff without restarting from the old sample.
  useEffect(() => {
    if (input.serverExpired) expireNowRef.current?.();
  }, [input.serverExpired]);

  return deadlineAt === null ? null : state;
}
