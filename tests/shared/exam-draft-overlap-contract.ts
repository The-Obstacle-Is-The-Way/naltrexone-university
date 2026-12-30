import { describe, expect, it } from 'vitest';
import type { PracticeSessionRepository } from '@/src/application/ports/repositories';

// One exam question open in two tabs, or on two devices. Each counts its own
// time on the question, so the later save can carry less time, or no choice.
// An exam choice cannot be cleared, so no choice only means that none was made
// there. This contract runs the same saves against
// FakePracticeSessionRepository and the Drizzle adapter on real Postgres.

export type ExamDraftOverlapHarness = {
  /** One active exam over one question, with nothing saved yet. */
  seed(): Promise<{
    repository: Pick<
      PracticeSessionRepository,
      'saveDraftAnswer' | 'findByIdAndUserId'
    >;
    sessionId: string;
    userId: string;
    questionId: string;
    firstChoiceId: string;
    secondChoiceId: string;
  }>;
};

type Save = { choice: 'first' | 'second' | null; cumulativeMs: number };

type Scenario = { name: string; saves: readonly Save[]; kept: Save };

const scenarios: readonly Scenario[] = [
  {
    name: 'keeps the longer time when a shorter visit is the first to choose',
    saves: [
      { choice: null, cumulativeMs: 60_000 },
      { choice: 'first', cumulativeMs: 10_000 },
    ],
    kept: { choice: null, cumulativeMs: 60_000 },
  },
  {
    name: 'accepts a new choice at equal time and keeps it through a replay',
    saves: [
      { choice: 'first', cumulativeMs: 10_000 },
      { choice: 'second', cumulativeMs: 10_000 },
      { choice: 'second', cumulativeMs: 10_000 },
    ],
    kept: { choice: 'second', cumulativeMs: 10_000 },
  },
  {
    name: 'keeps a saved choice when a longer visit elsewhere made none',
    saves: [
      { choice: 'first', cumulativeMs: 10_000 },
      { choice: null, cumulativeMs: 60_000 },
    ],
    kept: { choice: 'first', cumulativeMs: 60_000 },
  },
  {
    name: 'replaces a saved choice with one made after more time',
    saves: [
      { choice: 'first', cumulativeMs: 10_000 },
      { choice: 'second', cumulativeMs: 20_000 },
    ],
    kept: { choice: 'second', cumulativeMs: 20_000 },
  },
  {
    name: 'keeps the choice made after more time, and returns it',
    saves: [
      { choice: 'first', cumulativeMs: 20_000 },
      { choice: 'second', cumulativeMs: 10_000 },
    ],
    kept: { choice: 'first', cumulativeMs: 20_000 },
  },
];

export function runExamDraftOverlapContract(
  adapterName: string,
  createHarness: () => Promise<ExamDraftOverlapHarness>,
): void {
  describe(`${adapterName} overlapping exam drafts contract`, () => {
    it.each(scenarios)('$name', async ({ saves, kept }) => {
      const seeded = await (await createHarness()).seed();
      const choiceIds = {
        first: seeded.firstChoiceId,
        second: seeded.secondChoiceId,
      };
      const choiceIdOf = (choice: Save['choice']) =>
        choice === null ? null : choiceIds[choice];

      const returned = [];
      for (const { choice, cumulativeMs } of saves) {
        returned.push(
          await seeded.repository.saveDraftAnswer({
            sessionId: seeded.sessionId,
            userId: seeded.userId,
            questionId: seeded.questionId,
            selectedChoiceId: choiceIdOf(choice),
            cumulativeMs,
          }),
        );
      }

      const expected = {
        questionId: seeded.questionId,
        draftSelectedChoiceId: choiceIdOf(kept.choice),
        draftCumulativeMs: kept.cumulativeMs,
      };
      // Check the decision before any replay can hide the wrong reply.
      for (const response of returned.slice(1)) {
        expect(response).toMatchObject(expected);
      }
      const reloaded = await seeded.repository.findByIdAndUserId(
        seeded.sessionId,
        seeded.userId,
      );
      expect(reloaded?.questionStates).toMatchObject([expected]);
    });
  });
}
