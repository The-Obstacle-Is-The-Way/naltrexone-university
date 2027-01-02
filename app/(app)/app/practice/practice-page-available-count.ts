import type { countAvailableQuestions } from '@/app/(app)/app/shared/client-actions';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { shouldReportClientError } from '@/lib/report-client-error';
import { withTimeout } from '@/lib/with-timeout';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import type {
  QuestionDifficulty,
  QuestionProgressStatus,
} from '@/src/domain/value-objects';

const AVAILABLE_COUNT_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;
const AVAILABLE_COUNT_DEBOUNCE_MS = 200;

export type AvailableQuestionsCountStatus = 'idle' | 'loading' | 'error';

// The server takes a filter that is left out for "all", so the page names each.
export type AvailableQuestionsCountFilters = Required<
  RequestOf<typeof countAvailableQuestions>
>;

export function toAvailableQuestionsCountFilters(filters: {
  tagSlugs: string[];
  difficulty: QuestionDifficulty | null;
  status: QuestionProgressStatus;
}): AvailableQuestionsCountFilters {
  return {
    tagSlugs: filters.tagSlugs,
    difficulties: filters.difficulty ? [filters.difficulty] : [],
    statuses: [filters.status],
  };
}

export function createAvailableQuestionsCountEffect(input: {
  countAvailableQuestionsFn: (
    input: AvailableQuestionsCountFilters,
  ) => Promise<ActionResult<{ count: number }>>;
  debounceMs?: number;
  filters: AvailableQuestionsCountFilters;
  setAvailableCountStatus: (status: AvailableQuestionsCountStatus) => void;
  setAvailableCount: (count: number) => void;
  logError: (message: string, context: unknown) => void;
}): () => void {
  let mounted = true;
  const logError = input.logError;
  const debounceMs = input.debounceMs ?? AVAILABLE_COUNT_DEBOUNCE_MS;

  input.setAvailableCountStatus('loading');

  const run = () => {
    void (async () => {
      let res: Awaited<ReturnType<typeof input.countAvailableQuestionsFn>>;
      try {
        res = await withTimeout(
          input.countAvailableQuestionsFn(input.filters),
          AVAILABLE_COUNT_TIMEOUT_MS,
        );
      } catch (error) {
        if (!mounted) return;
        logError('Failed to count available questions', error);
        input.setAvailableCountStatus('error');
        return;
      }
      if (!mounted) return;

      if (!res.ok) {
        if (shouldReportClientError(res.error)) {
          logError('Failed to count available questions', res.error);
        }
        input.setAvailableCountStatus('error');
        return;
      }

      input.setAvailableCount(res.data.count);
      input.setAvailableCountStatus('idle');
    })();
  };

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  if (debounceMs > 0) {
    timeoutId = setTimeout(run, debounceMs);
  } else {
    run();
  }

  return () => {
    mounted = false;
    if (timeoutId) clearTimeout(timeoutId);
  };
}
