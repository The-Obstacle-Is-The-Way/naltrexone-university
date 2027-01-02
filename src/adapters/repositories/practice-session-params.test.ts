import { describe, expect, it } from 'vitest';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { toIdempotencyPublicError } from '@/src/adapters/shared/to-idempotency-public-error';
import type { PracticeSession } from '@/src/domain/entities';
import {
  parsePracticeSessionParamsJson,
  toPracticeSessionParamsJson,
} from './practice-session-params';

const questionId = crypto.randomUUID();
const secondQuestionId = crypto.randomUUID();
const draftSelectedChoiceId = crypto.randomUUID();
const ourOwnFailure = expect.objectContaining({
  code: 'INTERNAL_ERROR',
  message: expect.stringContaining('Invalid practice session parameters'),
});

describe('parsePracticeSessionParamsJson', () => {
  it('rejects non-UUID question IDs at the persistence metadata boundary', () => {
    expect(() =>
      parsePracticeSessionParamsJson({
        count: 1,
        tagSlugs: [],
        difficulties: [],
        questionIds: ['not-a-uuid'],
      }),
    ).toThrow(ourOwnFailure);
  });

  it('rejects empty question ID metadata', () => {
    expect(() =>
      parsePracticeSessionParamsJson({
        count: 1,
        tagSlugs: [],
        difficulties: [],
        questionIds: [],
      }),
    ).toThrow(ourOwnFailure);
  });

  it('rejects params when count does not match question ID metadata', () => {
    expect(() =>
      parsePracticeSessionParamsJson({
        count: 1,
        tagSlugs: [],
        difficulties: [],
        questionIds: [questionId, secondQuestionId],
      }),
    ).toThrow(ourOwnFailure);
  });

  it('names the refused fields in the log only, and never what was in them', () => {
    let refusal: unknown;
    try {
      parsePracticeSessionParamsJson({
        count: 'sentinel',
        tagSlugs: [],
        difficulties: ['sentinel'],
        questionIds: [questionId],
      });
    } catch (error) {
      refusal = error;
    }

    expect(projectSafeErrorDiagnostics(refusal)).toEqual({
      name: 'ApplicationError',
      code: 'INTERNAL_ERROR',
      fields: ['count', 'difficulties'],
    });
    expect(toIdempotencyPublicError(refusal)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal error',
    });
  });

  it('ignores stale questionStates when parsing immutable session metadata', () => {
    const parsed = parsePracticeSessionParamsJson({
      count: 1,
      tagSlugs: [],
      difficulties: [],
      questionIds: [questionId],
      questionStates: [
        {
          questionId: questionId,
          markedForReview: false,
          latestSelectedChoiceId: null,
          latestIsCorrect: null,
          latestAnsweredAt: null,
        },
      ],
    });

    expect(parsed).toEqual({
      count: 1,
      tagSlugs: [],
      difficulties: [],
      questionIds: [questionId],
    });
  });

  it('serializes only immutable session metadata', () => {
    const domainSession: PracticeSession = {
      id: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      mode: 'exam' as const,
      questionIds: [questionId],
      questionStates: [
        {
          questionId,
          questionRevisionId: crypto.randomUUID(),
          markedForReview: true,
          latestSelectedChoiceId: null,
          latestIsCorrect: null,
          latestAnsweredAt: null,
          draftSelectedChoiceId: draftSelectedChoiceId,
          draftSavedAt: new Date('2026-03-17T12:00:00.000Z'),
          draftCumulativeMs: 45_000,
          fairChanceAtEnd: null,
        },
      ],
      tagFilters: ['opioids'],
      difficultyFilters: ['hard'],
      startedAt: new Date('2026-03-17T12:00:00.000Z'),
      endedAt: null,
    };

    expect(toPracticeSessionParamsJson(domainSession)).toEqual({
      count: 1,
      tagSlugs: ['opioids'],
      difficulties: ['hard'],
      questionIds: [questionId],
    });
  });
});
