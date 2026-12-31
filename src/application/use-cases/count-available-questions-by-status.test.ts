import { describe, expect, it } from 'vitest';
import { createQuestion, createTag } from '@/src/domain/test-helpers';
import { FakeQuestionRepository } from '../test-helpers/fakes';
import { CountAvailableQuestionsByStatusUseCase } from './count-available-questions-by-status';

describe('CountAvailableQuestionsByStatusUseCase', () => {
  it("returns the repository's count for each status in one read", async () => {
    const tag = createTag({ id: 'tag_1', slug: 'opioids' });
    const questionRepository = new FakeQuestionRepository([
      createQuestion({ id: 'q1', difficulty: 'easy', tags: [tag] }),
      createQuestion({ id: 'q2', difficulty: 'hard', tags: [tag] }),
    ]);
    const useCase = new CountAvailableQuestionsByStatusUseCase(
      questionRepository,
    );

    await expect(
      useCase.execute({
        userId: 'user_1',
        tagSlugs: ['opioids'],
        difficulties: ['easy'],
      }),
    ).resolves.toEqual({
      counts: { unanswered: 1, incorrect: 1, bookmarked: 1 },
    });

    expect(questionRepository.countPublishedCandidateIdsByStatusCalls).toEqual([
      { userId: 'user_1', tagSlugs: ['opioids'], difficulties: ['easy'] },
    ]);
    expect(questionRepository.countPublishedCandidateIdsCalls).toEqual([]);
  });
});
