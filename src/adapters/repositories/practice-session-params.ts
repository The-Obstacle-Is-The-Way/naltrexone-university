import { z } from 'zod';
import {
  MAX_PRACTICE_SESSION_DIFFICULTY_FILTERS,
  MAX_PRACTICE_SESSION_QUESTIONS,
  MAX_PRACTICE_SESSION_TAG_FILTERS,
  MAX_TAG_SLUG_LENGTH,
} from '@/src/adapters/shared/validation-limits';
import { ApplicationError } from '@/src/application/errors';
import type { PracticeSession } from '@/src/domain/entities';
import { zDifficulty, zUuid } from '../shared/zod-schemas';

/**
 * Load-bearing persisted-data compatibility contract.
 *
 * This schema validates both new writes and every stored
 * practice_sessions.params_json row. Narrowing a limit or removing an enum
 * value requires a predeploy data audit plus any needed repair/contract
 * migration before the narrower reader ships. Widening a limit or adding an
 * enum value requires expand-first readers, including supported rollback
 * targets; otherwise enabling the new writes requires an explicit data-fenced
 * rollback policy and a tested downgrade/repair path.
 */
const practiceSessionParamsSchema = z
  .object({
    count: z.number().int().min(1).max(MAX_PRACTICE_SESSION_QUESTIONS),
    tagSlugs: z
      .array(z.string().min(1).max(MAX_TAG_SLUG_LENGTH))
      .max(MAX_PRACTICE_SESSION_TAG_FILTERS),
    difficulties: z
      .array(zDifficulty)
      .max(MAX_PRACTICE_SESSION_DIFFICULTY_FILTERS),
    // DEBT-433: this array's order is mirrored by
    // practice_session_question_states.position. Direct data repairs or
    // migrations that edit one side must transactionally update the other;
    // DrizzlePracticeSessionRepository.toOrderedDomainQuestionStates throws
    // INTERNAL_ERROR if count or order drift is detected at read time.
    questionIds: z
      .array(zUuid)
      .min(1)
      .max(MAX_PRACTICE_SESSION_QUESTIONS)
      .refine(
        (questionIds) => new Set(questionIds).size === questionIds.length,
        {
          message: 'questionIds must be unique',
        },
      ),
  })
  .refine((params) => params.count === params.questionIds.length, {
    message: 'count must match questionIds length',
    path: ['count'],
  });

export type PracticeSessionParamsJson = z.infer<
  typeof practiceSessionParamsSchema
>;

// Our own server builds this record and stores it, so one that fails the check
// is our failure and never the page's (DEBT-559).
export function parsePracticeSessionParamsJson(
  paramsJson: unknown,
): PracticeSessionParamsJson {
  let parsed: PracticeSessionParamsJson;
  try {
    parsed = practiceSessionParamsSchema.parse(paramsJson);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const cleanedFieldErrors: Record<string, string[]> = {};
      for (const [field, messages] of Object.entries(
        z.flattenError(error).fieldErrors,
      )) {
        if (Array.isArray(messages)) cleanedFieldErrors[field] = messages;
      }

      throw new ApplicationError(
        'INTERNAL_ERROR',
        `Invalid practice session parameters: ${error.message}`,
        cleanedFieldErrors,
        { cause: error },
      );
    }
    throw error;
  }

  return parsed;
}

export function toPracticeSessionParamsJson(
  session: PracticeSession,
): PracticeSessionParamsJson {
  return {
    count: session.questionIds.length,
    tagSlugs: [...session.tagFilters],
    difficulties: [...session.difficultyFilters],
    questionIds: [...session.questionIds],
  };
}
