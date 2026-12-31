import type {
  PublishedCandidateCountByStatus,
  QuestionRepository,
} from '@/src/application/ports/repositories';
import type { QuestionDifficulty } from '@/src/domain/value-objects';

export type CountAvailableQuestionsByStatusInput = {
  userId: string;
  tagSlugs: string[];
  difficulties: QuestionDifficulty[];
};

export type CountAvailableQuestionsByStatusOutput = {
  counts: PublishedCandidateCountByStatus;
};

/**
 * Quick Practice's three badges in one request. A browser sends server
 * actions one at a time, so three requests held up the learner's next click
 * (BUG-398).
 */
export class CountAvailableQuestionsByStatusUseCase {
  constructor(private readonly questions: QuestionRepository) {}

  async execute(
    input: CountAvailableQuestionsByStatusInput,
  ): Promise<CountAvailableQuestionsByStatusOutput> {
    return {
      counts: await this.questions.countPublishedCandidateIdsByStatus({
        userId: input.userId,
        tagSlugs: input.tagSlugs,
        difficulties: input.difficulties,
      }),
    };
  }
}
