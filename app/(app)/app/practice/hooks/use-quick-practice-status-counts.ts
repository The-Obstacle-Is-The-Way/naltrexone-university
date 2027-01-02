'use client';

import { useEffect, useMemo, useState } from 'react';
import { countAvailableQuestionsByStatus } from '@/app/(app)/app/shared/client-actions';
import {
  reportClientError,
  shouldReportClientError,
} from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import type { CountAvailableQuestionsByStatusOutput } from '@/src/adapters/controllers/practice-controller';
import type { QuestionProgressStatus } from '@/src/domain/value-objects';
import type { PracticeFilters } from '../practice-page-logic';

export type QuickPracticeStatusCounts = Record<
  QuestionProgressStatus,
  number | null
>;

// The server takes a filter that is left out for "all", so the page names each.
export type QuickPracticeStatusCountFilters = Required<
  RequestOf<typeof countAvailableQuestionsByStatus>
>;

export function createEmptyQuickPracticeStatusCounts(): QuickPracticeStatusCounts {
  return {
    unanswered: null,
    incorrect: null,
    bookmarked: null,
  };
}

export function createQuickPracticeStatusCountsEffect(input: {
  countAvailableQuestionsByStatusFn: (
    input: QuickPracticeStatusCountFilters,
  ) => Promise<ActionResult<CountAvailableQuestionsByStatusOutput>>;
  filters: QuickPracticeStatusCountFilters;
  setCounts: (counts: QuickPracticeStatusCounts) => void;
  logError: (message: string, context: unknown) => void;
}): () => void {
  let mounted = true;
  input.setCounts(createEmptyQuickPracticeStatusCounts());

  void (async () => {
    try {
      // One request for the three badges: a browser sends server actions one
      // at a time, so each extra one delays the learner's next (BUG-398).
      const result = await input.countAvailableQuestionsByStatusFn(
        input.filters,
      );

      if (!mounted) return;

      if (!result.ok) {
        if (shouldReportClientError(result.error)) {
          input.logError(
            'Failed to count available quick practice questions',
            result.error,
          );
        }
        input.setCounts(createEmptyQuickPracticeStatusCounts());
        return;
      }

      input.setCounts(result.data.counts);
    } catch (error) {
      if (!mounted) return;
      input.logError(
        'Failed to count available quick practice questions',
        error,
      );
      input.setCounts(createEmptyQuickPracticeStatusCounts());
    }
  })();

  return () => {
    mounted = false;
  };
}

export function useQuickPracticeStatusCounts(input: {
  filters: PracticeFilters;
  refreshSignal?: number | undefined;
}): QuickPracticeStatusCounts {
  const refreshSignal = input.refreshSignal ?? 0;
  const [counts, setCounts] = useState<QuickPracticeStatusCounts>(() =>
    createEmptyQuickPracticeStatusCounts(),
  );

  const serverFilters = useMemo(
    () => ({
      tagSlugs: input.filters.tagSlugs,
      difficulties: input.filters.difficulty ? [input.filters.difficulty] : [],
    }),
    [input.filters.tagSlugs, input.filters.difficulty],
  );

  useEffect(() => {
    // Read solely to invalidate the effect after local answer/bookmark commits.
    void refreshSignal;
    return createQuickPracticeStatusCountsEffect({
      countAvailableQuestionsByStatusFn: countAvailableQuestionsByStatus,
      filters: serverFilters,
      setCounts,
      logError: (_message: string, error: unknown) => {
        reportClientError(error, {
          component: 'UseQuickPracticeStatusCounts',
          action: 'loadCounts',
        });
      },
    });
  }, [serverFilters, refreshSignal]);

  return counts;
}
