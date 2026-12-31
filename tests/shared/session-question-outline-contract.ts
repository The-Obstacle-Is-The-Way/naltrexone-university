import { describe, expect, it } from 'vitest';
import type {
  QuestionRepository,
  QuestionRevisionBinding,
} from '@/src/application/ports/repositories';

// BUG-398: a session's question list reads an outline of each item, not its
// choices, explanation or tags. This contract runs the same scenarios against
// FakeQuestionRepository and the Drizzle adapter on real Postgres.

export type SessionQuestionOutlineHarness = {
  /**
   * Two published questions, each with two revisions that differ in stem,
   * difficulty and correct choice, the second current.
   */
  seed(): Promise<{
    repository: Pick<
      QuestionRepository,
      'findByIdsForSession' | 'findOutlinesForSession'
    >;
    questions: readonly [SeededRevisions, SeededRevisions];
  }>;
};

export type SeededRevisions = {
  questionId: string;
  currentRevisionId: string;
  earlierRevisionId: string;
};

const boundToCurrent = (question: SeededRevisions) => ({
  questionId: question.questionId,
  questionRevisionId: question.currentRevisionId,
});

const boundToEarlier = (question: SeededRevisions) => ({
  questionId: question.questionId,
  questionRevisionId: question.earlierRevisionId,
});

export function runSessionQuestionOutlineContract(
  adapterName: string,
  createHarness: () => Promise<SessionQuestionOutlineHarness>,
): void {
  describe(`${adapterName} session question outline contract`, () => {
    it('outlines each item as the full read returns it, in order, leaving out a missing question', async () => {
      const { repository, questions } = await (await createHarness()).seed();
      const [first, second] = questions;
      const items: readonly QuestionRevisionBinding[] = [
        boundToEarlier(second),
        {
          questionId: crypto.randomUUID(),
          questionRevisionId: crypto.randomUUID(),
        },
        boundToCurrent(first),
        boundToCurrent(second),
      ];

      const outlines = await repository.findOutlinesForSession(items);

      const full = await repository.findByIdsForSession(items);
      expect(full).toHaveLength(3);
      expect(outlines).toEqual(
        full.map(
          ({
            id,
            slug,
            stemMd,
            difficulty,
            availability,
            answerKeyChanged,
          }) => ({
            id,
            slug,
            stemMd,
            difficulty,
            availability,
            answerKeyChanged,
          }),
        ),
      );
      expect(outlines.map((outline) => outline.answerKeyChanged)).toEqual([
        true,
        false,
        false,
      ]);
    });

    it("refuses a revision that is not the question's", async () => {
      const { repository, questions } = await (await createHarness()).seed();
      const [first, second] = questions;

      await expect(
        repository.findOutlinesForSession([
          {
            questionId: first.questionId,
            questionRevisionId: second.currentRevisionId,
          },
          // The foreign revision is present in the batch, but it belongs
          // only to the second question.
          {
            questionId: second.questionId,
            questionRevisionId: second.currentRevisionId,
          },
        ]),
      ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    });

    it('outlines no items as none', async () => {
      const { repository } = await (await createHarness()).seed();

      await expect(repository.findOutlinesForSession([])).resolves.toEqual([]);
    });
  });
}
