import { z } from 'zod';
import {
  AllDifficulties,
  AllQuestionProgressStatuses,
} from '@/src/domain/value-objects';

export const zUuid = z.guid();

const MAX_SLUG_LENGTH = 255;

export const zQuestionSlug = z.string().min(1).max(MAX_SLUG_LENGTH);

export const zDifficulty = z.enum(AllDifficulties);

export const zQuestionProgressStatus = z.enum(AllQuestionProgressStatuses);

// A consent disclosure's version: its adoption date, with a revision suffix
// when a second text is adopted the same day (DEBT-414 F03).
export const zDisclosureVersion = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(\.\d+)?$/);

// A displayed trial offer's signature: an HMAC-SHA-256 in hex (DEBT-414 F19b).
export const zTrialOfferSignature = z.string().regex(/^[a-f0-9]{64}$/);
