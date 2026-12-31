import { describe, expect, it, vi } from 'vitest';
import {
  type ActionResult,
  err,
  ok,
} from '@/src/adapters/controllers/action-result';
import type { CountAvailableQuestionsByStatusOutput } from '@/src/adapters/controllers/practice-controller';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import {
  createEmptyQuickPracticeStatusCounts,
  createQuickPracticeStatusCountsEffect,
} from './use-quick-practice-status-counts';

describe('useQuickPracticeStatusCounts helpers', () => {
  const baseFilters = {
    tagSlugs: [] as const,
    difficulties: [] as const,
  };

  // BUG-398: a browser sends server actions one at a time, so a request per
  // badge held up the learner's next question.
  it('sets loading null counts, then every status from one request', async () => {
    const setCounts = vi.fn();
    const logger = new FakeLogger();
    const counts = { unanswered: 11, incorrect: 4, bookmarked: 2 };
    const countAvailableQuestionsByStatusFn = vi.fn(async () => ok({ counts }));

    createQuickPracticeStatusCountsEffect({
      countAvailableQuestionsByStatusFn,
      filters: baseFilters,
      setCounts,
      logError: (message, error) => logger.error({ error }, message),
    });

    expect(setCounts).toHaveBeenCalledWith(
      createEmptyQuickPracticeStatusCounts(),
    );

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(countAvailableQuestionsByStatusFn.mock.calls).toEqual([
      [baseFilters],
    ]);
    expect(setCounts).toHaveBeenLastCalledWith(counts);
    expect(logger.errorCalls).toEqual([]);
  });

  it.each(['success', 'error', 'rejection'] as const)(
    'ignores a late %s after a newer count request takes over',
    async (outcome) => {
      const counts = { unanswered: 8, incorrect: 2, bookmarked: 1 };
      const response =
        createDeferred<ActionResult<CountAvailableQuestionsByStatusOutput>>();
      const updates: unknown[] = [];
      const logError = vi.fn();
      const shared = {
        filters: baseFilters,
        setCounts: (value: unknown) => updates.push(value),
        logError,
      };
      const cancel = createQuickPracticeStatusCountsEffect({
        ...shared,
        countAvailableQuestionsByStatusFn: () => response.promise,
      });
      cancel();
      createQuickPracticeStatusCountsEffect({
        ...shared,
        countAvailableQuestionsByStatusFn: async () => ok({ counts }),
      });
      await Promise.resolve();
      if (outcome === 'success') {
        response.resolve(ok({ counts: { ...counts, unanswered: 9 } }));
      } else if (outcome === 'error') {
        response.resolve(err('INTERNAL_ERROR', 'Late failure'));
      } else {
        response.reject(new Error('Late rejection'));
      }
      await Promise.resolve();
      expect(updates).toEqual([
        createEmptyQuickPracticeStatusCounts(),
        createEmptyQuickPracticeStatusCounts(),
        counts,
      ]);
      expect(logError).not.toHaveBeenCalled();
    },
  );

  it('falls back to labels-without-counts when the count request returns non-ok', async () => {
    const setCounts = vi.fn();
    const logError = vi.fn();

    createQuickPracticeStatusCountsEffect({
      countAvailableQuestionsByStatusFn: async () =>
        err('INTERNAL_ERROR', 'failed'),
      filters: baseFilters,
      setCounts,
      logError,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(setCounts).toHaveBeenLastCalledWith(
      createEmptyQuickPracticeStatusCounts(),
    );
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith(
      'Failed to count available quick practice questions',
      expect.objectContaining({
        code: 'INTERNAL_ERROR',
        message: 'failed',
      }),
    );
  });

  it('falls back to labels-without-counts when count request throws', async () => {
    const setCounts = vi.fn();
    const logError = vi.fn();

    createQuickPracticeStatusCountsEffect({
      countAvailableQuestionsByStatusFn: async () => {
        throw new Error('boom');
      },
      filters: baseFilters,
      setCounts,
      logError,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(setCounts).toHaveBeenLastCalledWith(
      createEmptyQuickPracticeStatusCounts(),
    );
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it('does not log expected business quick-practice count failures', async () => {
    const setCounts = vi.fn();
    const logError = vi.fn();

    createQuickPracticeStatusCountsEffect({
      countAvailableQuestionsByStatusFn: async () =>
        err('UNAUTHENTICATED', 'Authentication required'),
      filters: baseFilters,
      setCounts,
      logError,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(setCounts).toHaveBeenLastCalledWith(
      createEmptyQuickPracticeStatusCounts(),
    );
    expect(logError).not.toHaveBeenCalled();
  });
});
