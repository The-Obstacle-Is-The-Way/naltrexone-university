import { describe, expect, it } from 'vitest';
import { EXAM_DRAFT_SAVE_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import { ApplicationError } from '@/src/application/errors';
import { FakeRateLimiter } from '@/src/application/test-helpers/fakes';
import { SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS } from '@/src/application/use-cases/save-exam-draft-answer';
import { saveExamDraftAnswer } from './practice-controller';
import { createDeps } from './test-helpers/practice-controller-test-helpers';

// A session item's bound revision is internal (ADR-021): the client never
// receives it.
const BOUND_REVISION_ID = '55555555-5555-5555-5555-555555555555';

// The fields the client sees: the bound revision (ADR-021) and the fair-chance
// record (DEBT-494) are internal.
function withoutRevision<
  T extends { questionRevisionId: string; fairChanceAtEnd: boolean | null },
>({
  questionRevisionId: _boundRevision,
  fairChanceAtEnd: _fairChance,
  ...visible
}: T) {
  return visible;
}

describe('practice-controller', () => {
  describe('saveExamDraftAnswer', () => {
    it('returns VALIDATION_ERROR when input is invalid', async () => {
      const deps = createDeps();

      const result = await saveExamDraftAnswer(
        {
          sessionId: 'bad',
          questionId: 'still-bad',
          selectedChoiceId: 'also-bad',
          cumulativeMs: -1,
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: {
            sessionId: expect.any(Array),
            questionId: expect.any(Array),
            selectedChoiceId: expect.any(Array),
            cumulativeMs: expect.any(Array),
          },
        },
      });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([]);
    });

    it('passes cumulativeMs over a day to the use case (BUG-371)', async () => {
      const deps = createDeps();

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS + 1,
        },
        deps,
      );

      expect(result).toMatchObject({ ok: true });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([
        expect.objectContaining({
          cumulativeMs: SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS + 1,
        }),
      ]);
    });

    it('accepts cumulativeMs at the draft maximum boundary', async () => {
      const saveDraftOutput = {
        questionId: '22222222-2222-2222-2222-222222222222',
        questionRevisionId: BOUND_REVISION_ID,
        markedForReview: false,
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: new Date('2026-02-01T00:00:10.000Z'),
        draftSelectedChoiceId: '33333333-3333-3333-3333-333333333333',
        draftSavedAt: new Date('2026-02-01T00:00:00.000Z'),
        draftCumulativeMs: SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS,
        fairChanceAtEnd: null,
      } as const;
      const deps = createDeps({ saveDraftOutput });
      const expectedOutput = {
        ...withoutRevision(saveDraftOutput),
        latestAnsweredAt: '2026-02-01T00:00:10.000Z',
        draftSavedAt: '2026-02-01T00:00:00.000Z',
      };

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS,
        },
        deps,
      );

      expect(result).toEqual({ ok: true, data: expectedOutput });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS,
        },
      ]);
    });

    it('accepts a time-only draft save with null selectedChoiceId', async () => {
      const saveDraftOutput = {
        questionId: '22222222-2222-2222-2222-222222222222',
        questionRevisionId: BOUND_REVISION_ID,
        markedForReview: false,
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: null,
        draftSelectedChoiceId: null,
        draftSavedAt: new Date('2026-02-01T00:00:00.000Z'),
        draftCumulativeMs: 15_000,
        fairChanceAtEnd: null,
      } as const;
      const deps = createDeps({ saveDraftOutput });

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: null,
          cumulativeMs: 15_000,
        },
        deps,
      );

      expect(result).toEqual({
        ok: true,
        data: {
          ...withoutRevision(saveDraftOutput),
          draftSavedAt: '2026-02-01T00:00:00.000Z',
        },
      });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: null,
          cumulativeMs: 15_000,
        },
      ]);
    });

    it('returns UNAUTHENTICATED when unauthenticated', async () => {
      const deps = createDeps({ user: null });

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: 30_000,
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([]);
    });

    it('returns UNSUBSCRIBED when not entitled', async () => {
      const deps = createDeps({ isEntitled: false });

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: 30_000,
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNSUBSCRIBED' },
      });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([]);
    });

    it('returns saved draft state when use case succeeds', async () => {
      const saveDraftOutput = {
        questionId: '22222222-2222-2222-2222-222222222222',
        questionRevisionId: BOUND_REVISION_ID,
        markedForReview: false,
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: new Date('2026-02-01T00:00:10.000Z'),
        draftSelectedChoiceId: '33333333-3333-3333-3333-333333333333',
        draftSavedAt: new Date('2026-02-01T00:00:00.000Z'),
        draftCumulativeMs: 50_000,
        fairChanceAtEnd: null,
      } as const;

      const deps = createDeps({ saveDraftOutput });
      const expectedOutput = {
        ...withoutRevision(saveDraftOutput),
        latestAnsweredAt: '2026-02-01T00:00:10.000Z',
        draftSavedAt: '2026-02-01T00:00:00.000Z',
      };

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: 50_000,
        },
        deps,
      );

      expect(result).toEqual({ ok: true, data: expectedOutput });
      expect(deps.saveExamDraftAnswerUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: 50_000,
        },
      ]);
    });

    it('limits the 121st draft save within the per-user minute', async () => {
      const rateLimiter = new FakeRateLimiter([
        ...Array.from({ length: EXAM_DRAFT_SAVE_RATE_LIMIT.limit }, () => ({
          success: true,
          limit: EXAM_DRAFT_SAVE_RATE_LIMIT.limit,
          remaining: 1,
          retryAfterSeconds: 0,
        })),
        {
          success: false,
          limit: EXAM_DRAFT_SAVE_RATE_LIMIT.limit,
          remaining: 0,
          retryAfterSeconds: 1,
        },
      ]);
      const deps = createDeps({ rateLimiter });
      const input = {
        sessionId: '11111111-1111-1111-1111-111111111111',
        questionId: '22222222-2222-2222-2222-222222222222',
        selectedChoiceId: '33333333-3333-3333-3333-333333333333',
        cumulativeMs: 50_000,
      } as const;

      for (let call = 0; call < EXAM_DRAFT_SAVE_RATE_LIMIT.limit; call++) {
        await expect(saveExamDraftAnswer(input, deps)).resolves.toMatchObject({
          ok: true,
        });
      }
      await expect(saveExamDraftAnswer(input, deps)).resolves.toMatchObject({
        ok: false,
        error: { code: 'RATE_LIMITED' },
      });

      expect(deps.saveExamDraftAnswerUseCase.inputs).toHaveLength(
        EXAM_DRAFT_SAVE_RATE_LIMIT.limit,
      );
      expect(rateLimiter.inputs).toHaveLength(
        EXAM_DRAFT_SAVE_RATE_LIMIT.limit + 1,
      );
      expect(new Set(rateLimiter.inputs.map(({ key }) => key))).toEqual(
        new Set([`practice:saveExamDraftAnswer:${deps._fixtures.userId}`]),
      );
    });

    it('surfaces expired exam draft saves as a CONFLICT ActionResult', async () => {
      const deps = createDeps({
        saveDraftThrows: new ApplicationError(
          'CONFLICT',
          'Exam time has expired',
        ),
      });

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: 50_000,
        },
        deps,
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'CONFLICT', message: 'Exam time has expired' },
      });
    });

    it('returns INTERNAL_ERROR when the saved draft payload is malformed', async () => {
      const deps = createDeps({
        saveDraftOutput: {
          questionId: '22222222-2222-2222-2222-222222222222',
          questionRevisionId: BOUND_REVISION_ID,
          markedForReview: false,
          latestSelectedChoiceId: null,
          latestIsCorrect: null,
          latestAnsweredAt: null,
          draftSelectedChoiceId: '33333333-3333-3333-3333-333333333333',
          draftSavedAt: new Date('2026-02-01T00:00:00.000Z'),
          draftCumulativeMs: -1,
          fairChanceAtEnd: null,
        },
      });

      const result = await saveExamDraftAnswer(
        {
          sessionId: '11111111-1111-1111-1111-111111111111',
          questionId: '22222222-2222-2222-2222-222222222222',
          selectedChoiceId: '33333333-3333-3333-3333-333333333333',
          cumulativeMs: 50_000,
        },
        deps,
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
      });
    });
  });
});
