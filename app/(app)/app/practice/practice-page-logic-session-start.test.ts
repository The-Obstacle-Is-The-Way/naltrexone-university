import { describe, expect, it, vi } from 'vitest';
import { startSession } from '@/app/(app)/app/practice/practice-page-logic';
import { toPracticeSessionRoute } from '@/lib/routes';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { ApplicationConflictReasons } from '@/src/application/errors';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

const { fixtureSession1Id } = vi.hoisted(() => ({
  fixtureSession1Id: crypto.randomUUID(),
}));

const refuseStartKeyRetirement = () => false;

describe('practice-page-logic session start', () => {
  describe('startSession', () => {
    it('sets error state when controller fails', async () => {
      const setSessionStartStatus = vi.fn();
      const setSessionStartError = vi.fn();
      const setIdempotencyKey = vi.fn();

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: {
          tagSlugs: ['alcohol'],
          difficulty: null,
          status: 'unanswered',
        },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () => err('NOT_FOUND', 'No questions'),
        setSessionStartStatus,
        setSessionStartError,
        navigateTo: vi.fn(),
      });

      expect(setSessionStartStatus).toHaveBeenCalledWith('error');
      expect(setSessionStartError).toHaveBeenCalledWith('No questions');
      expect(setIdempotencyKey).toHaveBeenCalledWith('idem_2');
    });

    it('navigates to the session route on success without toast params when counts match', async () => {
      const startPracticeSessionFn = vi.fn(async () =>
        ok({
          sessionId: fixtureSession1Id,
          requestedCount: 10,
          actualCount: 10,
        }),
      );
      const navigateTo = vi.fn();
      const setIdempotencyKey = vi.fn();

      await startSession({
        sessionMode: 'exam',
        sessionCount: 10,
        filters: {
          tagSlugs: ['opioids'],
          difficulty: 'hard',
          status: 'unanswered',
        },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo,
      });

      expect(startPracticeSessionFn).toHaveBeenCalledWith({
        mode: 'exam',
        count: 10,
        idempotencyKey: 'idem_1',
        tagSlugs: ['opioids'],
        difficulties: ['hard'],
        statuses: ['unanswered'],
      });
      expect(navigateTo).toHaveBeenCalledWith(
        toPracticeSessionRoute(fixtureSession1Id),
      );
      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('includes requested/actual counts in the session_started toast when fewer questions are available than requested', async () => {
      const startPracticeSessionFn = vi.fn(async () =>
        ok({
          sessionId: fixtureSession1Id,
          requestedCount: 50,
          actualCount: 30,
        }),
      );
      const navigateTo = vi.fn();

      await startSession({
        sessionMode: 'exam',
        sessionCount: 50,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey: vi.fn(),
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo,
      });

      expect(navigateTo).toHaveBeenCalledWith(
        `${toPracticeSessionRoute(fixtureSession1Id)}?toast=session_started&requestedCount=50&actualCount=30`,
      );
    });

    it('sets error state when controller throws', async () => {
      const setSessionStartStatus = vi.fn();
      const setSessionStartError = vi.fn();
      const setIdempotencyKey = vi.fn();
      const setConcurrentExecutionUncertainty = vi.fn();

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: {
          tagSlugs: ['alcohol'],
          difficulty: null,
          status: 'unanswered',
        },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        setConcurrentExecutionUncertainty,
        startPracticeSessionFn: async () => {
          throw new Error('Boom');
        },
        setSessionStartStatus,
        setSessionStartError,
        navigateTo: vi.fn(),
      });

      expect(setSessionStartStatus).toHaveBeenCalledWith('error');
      expect(setSessionStartError).toHaveBeenCalledWith('Boom');
      expect(setIdempotencyKey).not.toHaveBeenCalled();
      expect(setConcurrentExecutionUncertainty).toHaveBeenCalledExactlyOnceWith(
        true,
      );
    });

    it('reports thrown session start errors while preserving error UI state', async () => {
      const error = new Error('Boom');
      const reportError = vi.fn();
      const setSessionStartStatus = vi.fn();
      const setSessionStartError = vi.fn();
      const setIdempotencyKey = vi.fn();

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: {
          tagSlugs: ['alcohol'],
          difficulty: null,
          status: 'unanswered',
        },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () => {
          throw error;
        },
        reportError,
        setSessionStartStatus,
        setSessionStartError,
        navigateTo: vi.fn(),
      });

      expect(reportError).toHaveBeenCalledWith(error, {
        action: 'startSession',
      });
      expect(setSessionStartStatus).toHaveBeenCalledWith('error');
      expect(setSessionStartError).toHaveBeenCalledWith('Boom');
      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('preserves session start error handling when reportError throws', async () => {
      const error = new Error('Boom');
      const reportError = vi.fn(() => {
        throw new Error('reporter failed');
      });
      const setSessionStartStatus = vi.fn();
      const setSessionStartError = vi.fn();
      const setIdempotencyKey = vi.fn();

      await expect(
        startSession({
          sessionMode: 'tutor',
          sessionCount: 20,
          filters: {
            tagSlugs: ['alcohol'],
            difficulty: null,
            status: 'unanswered',
          },
          idempotencyKey: 'idem_1',
          createIdempotencyKey: () => 'idem_2',
          setIdempotencyKey,
          tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
          startPracticeSessionFn: async () => {
            throw error;
          },
          reportError,
          setSessionStartStatus,
          setSessionStartError,
          navigateTo: vi.fn(),
        }),
      ).resolves.toBeUndefined();

      expect(reportError).toHaveBeenCalledWith(error, {
        action: 'startSession',
      });
      expect(setSessionStartStatus).toHaveBeenCalledWith('error');
      expect(setSessionStartError).toHaveBeenCalledWith('Boom');
      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('preserves the key when a concurrent same-key request may still finish', async () => {
      const setIdempotencyKey = vi.fn();
      const setConcurrentExecutionUncertainty = vi.fn();
      const tryRetireIdempotencyKeyAfterProvenAbsence = vi.fn(() => false);
      const refreshIncompleteSession = vi.fn(async () => ({
        kind: 'loaded' as const,
        session: null,
      }));

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence,
        setConcurrentExecutionUncertainty,
        startPracticeSessionFn: async () =>
          err('CONFLICT', 'Request is still running', undefined, {
            reason: ApplicationConflictReasons.ConcurrentRequestInProgress,
          }),
        refreshIncompleteSession,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(refreshIncompleteSession).toHaveBeenCalledTimes(1);
      expect(setIdempotencyKey).not.toHaveBeenCalled();
      expect(tryRetireIdempotencyKeyAfterProvenAbsence).toHaveBeenCalledTimes(
        1,
      );
      expect(setConcurrentExecutionUncertainty).toHaveBeenCalledExactlyOnceWith(
        true,
      );
    });

    it('preserves the key and refreshes the panel when a concurrent request already committed', async () => {
      const setIdempotencyKey = vi.fn();
      const refreshIncompleteSession = vi.fn(async () => ({
        kind: 'loaded' as const,
        session: { sessionId: fixtureSession1Id },
      }));

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () =>
          err('CONFLICT', 'Request is still running', undefined, {
            reason: ApplicationConflictReasons.ConcurrentRequestInProgress,
          }),
        refreshIncompleteSession,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(refreshIncompleteSession).toHaveBeenCalledTimes(1);
      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('refreshes recovery state and rotates after a typed incomplete-session conflict', async () => {
      const setIdempotencyKey = vi.fn();
      const refreshIncompleteSession = vi.fn(async () => ({
        kind: 'loaded' as const,
        session: null,
      }));

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () =>
          err('CONFLICT', 'Incomplete session exists', undefined, {
            reason: 'incomplete_practice_session_exists',
          }),
        refreshIncompleteSession,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(refreshIncompleteSession).toHaveBeenCalledTimes(1);
      // The determinate conflict already consumed and rotated its cached key;
      // authoritative absence must not mint a second replacement.
      expect(setIdempotencyKey).toHaveBeenCalledTimes(1);
      expect(setIdempotencyKey).toHaveBeenCalledWith('idem_2');
    });

    it('refreshes recovery state after a non-conflict failure so a committed session can surface', async () => {
      const setIdempotencyKey = vi.fn();
      const setConcurrentExecutionUncertainty = vi.fn();
      const refreshIncompleteSession = vi.fn(async () => ({
        kind: 'loaded' as const,
        session: { sessionId: fixtureSession1Id },
      }));

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        setConcurrentExecutionUncertainty,
        // The cache-error-and-throw arm replays INTERNAL_ERROR after a
        // committed session; only the refetch can render Resume/Abandon.
        startPracticeSessionFn: async () =>
          err('INTERNAL_ERROR', 'Failed to start practice session'),
        refreshIncompleteSession,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(refreshIncompleteSession).toHaveBeenCalledTimes(1);
      expect(setIdempotencyKey).not.toHaveBeenCalled();
      expect(setConcurrentExecutionUncertainty).toHaveBeenCalledExactlyOnceWith(
        false,
      );
    });

    it('retires a preserved start key when refresh proves no incomplete session remains', async () => {
      const setIdempotencyKey = vi.fn();
      const tryRetireIdempotencyKeyAfterProvenAbsence = vi.fn(() => {
        setIdempotencyKey('idem_2');
        return true;
      });
      const refreshIncompleteSession = vi.fn(async () => ({
        kind: 'loaded' as const,
        session: null,
      }));

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence,
        // The preserved key replays the post-commit outcome-store failure.
        // Authoritative absence means the referred-to session was resolved
        // elsewhere, so replay can no longer recover anything useful.
        startPracticeSessionFn: async () =>
          err('INTERNAL_ERROR', 'Failed to record committed start outcome'),
        refreshIncompleteSession,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(refreshIncompleteSession).toHaveBeenCalledTimes(1);
      expect(tryRetireIdempotencyKeyAfterProvenAbsence).toHaveBeenCalledTimes(
        1,
      );
      expect(setIdempotencyKey).toHaveBeenCalledTimes(1);
      expect(setIdempotencyKey).toHaveBeenCalledWith('idem_2');
    });

    it('does not bypass the owner when proven-absence retirement is refused', async () => {
      const setIdempotencyKey = vi.fn();
      const tryRetireIdempotencyKeyAfterProvenAbsence = vi.fn(() => false);

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence,
        startPracticeSessionFn: async () =>
          err('INTERNAL_ERROR', 'Failed to record committed start outcome'),
        refreshIncompleteSession: async () => ({
          kind: 'loaded' as const,
          session: null,
        }),
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(tryRetireIdempotencyKeyAfterProvenAbsence).toHaveBeenCalledTimes(
        1,
      );
      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('preserves a start key when the incomplete-session refresh fails', async () => {
      const setIdempotencyKey = vi.fn();

      await startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () =>
          err('INTERNAL_ERROR', 'Failed to record committed start outcome'),
        refreshIncompleteSession: async () => ({ kind: 'failed' as const }),
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('does not retire a newer intent key when an older refresh proves absence', async () => {
      const refresh = createDeferred<{
        kind: 'loaded';
        session: null;
      }>();
      const refreshStarted = createDeferred<void>();
      const setIdempotencyKey = vi.fn();
      let latestKey = 'idem_1';

      const start = startSession({
        sessionMode: 'tutor',
        sessionCount: 20,
        filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
        idempotencyKey: 'idem_1',
        getLatestIdempotencyKey: () => latestKey,
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () =>
          err('INTERNAL_ERROR', 'Failed to record committed start outcome'),
        refreshIncompleteSession: async () => {
          refreshStarted.resolve();
          return refresh.promise;
        },
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo: vi.fn(),
      });

      await refreshStarted.promise;
      latestKey = 'newer-intent-key';
      refresh.resolve({ kind: 'loaded', session: null });
      await start;

      expect(setIdempotencyKey).not.toHaveBeenCalled();
    });

    it('reports a failed incomplete-session refresh without replacing the primary conflict', async () => {
      const refreshError = new Error('Refresh failed');
      const reportError = vi.fn();
      const setSessionStartStatus = vi.fn();
      const setSessionStartError = vi.fn();

      await expect(
        startSession({
          sessionMode: 'tutor',
          sessionCount: 20,
          filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
          idempotencyKey: 'idem_1',
          createIdempotencyKey: () => 'idem_2',
          setIdempotencyKey: vi.fn(),
          tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
          startPracticeSessionFn: async () =>
            err('CONFLICT', 'Incomplete session exists', undefined, {
              reason: 'incomplete_practice_session_exists',
            }),
          refreshIncompleteSession: async () => {
            throw refreshError;
          },
          reportError,
          setSessionStartStatus,
          setSessionStartError,
          navigateTo: vi.fn(),
        }),
      ).resolves.toBeUndefined();

      expect(reportError).toHaveBeenCalledWith(refreshError, {
        action: 'refreshIncompleteSession',
      });
      expect(setSessionStartStatus).toHaveBeenLastCalledWith('error');
      expect(setSessionStartError).toHaveBeenLastCalledWith(
        'Incomplete session exists',
      );
    });

    it('preserves the primary conflict when refresh error reporting also fails', async () => {
      const refreshError = new Error('Refresh failed');

      await expect(
        startSession({
          sessionMode: 'tutor',
          sessionCount: 20,
          filters: { tagSlugs: [], difficulty: null, status: 'unanswered' },
          idempotencyKey: 'idem_1',
          createIdempotencyKey: () => 'idem_2',
          setIdempotencyKey: vi.fn(),
          tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
          startPracticeSessionFn: async () =>
            err('CONFLICT', 'Incomplete session exists', undefined, {
              reason: 'incomplete_practice_session_exists',
            }),
          refreshIncompleteSession: async () => {
            throw refreshError;
          },
          reportError: () => {
            throw new Error('Reporter failed');
          },
          setSessionStartStatus: vi.fn(),
          setSessionStartError: vi.fn(),
          navigateTo: vi.fn(),
        }),
      ).resolves.toBeUndefined();
    });

    it('settles its claim without navigating when unmounted during startSession', async () => {
      const deferred =
        createDeferred<
          ActionResult<{
            sessionId: string;
            requestedCount: number;
            actualCount: number;
          }>
        >();
      let mounted = true;

      const navigateTo = vi.fn();
      const setConcurrentExecutionUncertainty = vi.fn();

      const promise = startSession({
        sessionMode: 'exam',
        sessionCount: 10,
        filters: {
          tagSlugs: ['opioids'],
          difficulty: 'hard',
          status: 'unanswered',
        },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey: vi.fn(),
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () => deferred.promise,
        setConcurrentExecutionUncertainty,
        setSessionStartStatus: vi.fn(),
        setSessionStartError: vi.fn(),
        navigateTo,
        isMounted: () => mounted,
      });

      mounted = false;
      deferred.resolve(
        ok({
          sessionId: fixtureSession1Id,
          requestedCount: 10,
          actualCount: 10,
        }),
      );
      await promise;

      expect(navigateTo).not.toHaveBeenCalled();
      expect(setConcurrentExecutionUncertainty).toHaveBeenCalledExactlyOnceWith(
        false,
      );
    });

    it('reports thrown session start errors after unmount without applying error UI state', async () => {
      const deferred =
        createDeferred<
          ActionResult<{
            sessionId: string;
            requestedCount: number;
            actualCount: number;
          }>
        >();
      const error = new Error('Boom');
      let mounted = true;

      const reportError = vi.fn();
      const setSessionStartStatus = vi.fn();
      const setSessionStartError = vi.fn();
      const setIdempotencyKey = vi.fn();

      const promise = startSession({
        sessionMode: 'exam',
        sessionCount: 10,
        filters: {
          tagSlugs: ['opioids'],
          difficulty: 'hard',
          status: 'unanswered',
        },
        idempotencyKey: 'idem_1',
        createIdempotencyKey: () => 'idem_2',
        setIdempotencyKey,
        tryRetireIdempotencyKeyAfterProvenAbsence: refuseStartKeyRetirement,
        startPracticeSessionFn: async () => deferred.promise,
        reportError,
        setSessionStartStatus,
        setSessionStartError,
        navigateTo: vi.fn(),
        isMounted: () => mounted,
      });

      mounted = false;
      deferred.reject(error);
      await promise;

      expect(reportError).toHaveBeenCalledWith(error, {
        action: 'startSession',
      });
      expect(setSessionStartStatus).not.toHaveBeenCalledWith('error');
      expect(setSessionStartError).not.toHaveBeenCalledWith('Boom');
      expect(setIdempotencyKey).not.toHaveBeenCalledWith('idem_2');
    });
  });
});
