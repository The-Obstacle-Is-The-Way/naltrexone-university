import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { QuestionRevisionBinding } from '@/src/application/ports/repositories';
import {
  FakeQuestionRepository,
  FakeTagRepository,
} from '@/src/application/test-helpers/fakes';
import type { Question } from '@/src/domain/entities';
import { createQuestion, createTag } from '@/src/domain/test-helpers';

function bindingOf(question: Question): QuestionRevisionBinding {
  return { questionId: question.id, questionRevisionId: question.revisionId };
}

vi.mock('server-only', () => ({}));

vi.mock('react', () => ({
  cache<TArgs extends readonly unknown[], TResult>(
    fn: (...args: TArgs) => TResult,
  ) {
    const results = new Map<string, TResult>();

    return (...args: TArgs): TResult => {
      const cacheKey = JSON.stringify(args);
      if (!results.has(cacheKey)) {
        results.set(cacheKey, fn(...args));
      }

      return results.get(cacheKey) as TResult;
    };
  },
}));

let createRequestCachedQuestionRepository: typeof import('./cached-reads').createRequestCachedQuestionRepository;
let createRequestCachedTagRepository: typeof import('./cached-reads').createRequestCachedTagRepository;

beforeAll(async () => {
  ({ createRequestCachedQuestionRepository, createRequestCachedTagRepository } =
    await import('./cached-reads'));
});

describe('cached-reads coverage seam', () => {
  it('deduplicates session-owned id reads through the request cache wrapper', async () => {
    class CountingQuestionRepository extends FakeQuestionRepository {
      findByIdForSessionCallCount = 0;

      override async findByIdForSession(item: QuestionRevisionBinding) {
        this.findByIdForSessionCallCount += 1;
        return super.findByIdForSession(item);
      }
    }

    const question = createQuestion({
      id: 'question-1',
      slug: 'question-1',
      status: 'archived',
    });
    const rawRepository = new CountingQuestionRepository([question]);
    const repository = createRequestCachedQuestionRepository(rawRepository);

    const first = await repository.findByIdForSession(bindingOf(question));
    const second = await repository.findByIdForSession(bindingOf(question));

    expect(rawRepository.findByIdForSessionCallCount).toBe(1);
    expect(first?.status).toBe('archived');
    expect(second?.status).toBe('archived');
  });

  it('deduplicates a slug-to-id lookup within a render', async () => {
    class CountingQuestionRepository extends FakeQuestionRepository {
      findIdBySlugCallCount = 0;

      override async findIdBySlug(slug: string) {
        this.findIdBySlugCallCount += 1;
        return super.findIdBySlug(slug);
      }
    }
    const rawRepository = new CountingQuestionRepository([
      createQuestion({
        id: 'question-1',
        slug: 'question-1',
        status: 'archived',
      }),
    ]);
    const repository = createRequestCachedQuestionRepository(rawRepository);

    await expect(repository.findIdBySlug('question-1')).resolves.toBe(
      'question-1',
    );
    await expect(repository.findIdBySlug('question-1')).resolves.toBe(
      'question-1',
    );
    expect(rawRepository.findIdBySlugCallCount).toBe(1);
  });

  it('never serves one revision of a session item for another', async () => {
    const current = createQuestion({ id: 'question-1', stemMd: 'Current' });
    const bound = createQuestion({
      id: 'question-1',
      revisionId: crypto.randomUUID(),
      stemMd: 'Bound',
    });
    const repository = createRequestCachedQuestionRepository(
      new FakeQuestionRepository([current, bound]),
    );

    const currentRead = await repository.findByIdForSession(bindingOf(current));
    const boundRead = await repository.findByIdForSession(bindingOf(bound));
    const [boundBatchRead] = await repository.findByIdsForSession([
      bindingOf(bound),
    ]);

    expect(currentRead?.stemMd).toBe('Current');
    expect(boundRead?.stemMd).toBe('Bound');
    expect(boundBatchRead?.stemMd).toBe('Bound');
  });

  // Two of a learner's attempts can bind one question at different revisions.
  it('keeps two owned bindings of one question apart in a batch read', async () => {
    const current = createQuestion({ id: 'question-1', stemMd: 'Current' });
    const older = createQuestion({
      id: 'question-1',
      revisionId: crypto.randomUUID(),
      stemMd: 'Older',
    });
    const repository = createRequestCachedQuestionRepository(
      new FakeQuestionRepository([current, older]),
    );
    const read = await repository.findByIdsForSession([
      bindingOf(older),
      bindingOf(current),
      { questionId: 'missing', questionRevisionId: crypto.randomUUID() },
      bindingOf(older),
    ]);

    expect(read.map((question) => question.stemMd)).toEqual([
      'Older',
      'Current',
      'Older',
    ]);
  });

  it('normalizes session-owned batch reads while preserving caller order', async () => {
    class CountingQuestionRepository extends FakeQuestionRepository {
      findByIdsForSessionCallCount = 0;

      override async findByIdsForSession(
        items: readonly QuestionRevisionBinding[],
      ) {
        this.findByIdsForSessionCallCount += 1;
        return super.findByIdsForSession(items);
      }
    }

    const a = createQuestion({
      id: 'a',
      slug: 'question-a',
      status: 'archived',
    });
    const b = createQuestion({ id: 'b', slug: 'question-b', status: 'draft' });
    const rawRepository = new CountingQuestionRepository([a, b]);
    const repository = createRequestCachedQuestionRepository(rawRepository);

    const first = await repository.findByIdsForSession(
      [b, a, a].map(bindingOf),
    );
    const second = await repository.findByIdsForSession([a, b].map(bindingOf));

    expect(rawRepository.findByIdsForSessionCallCount).toBe(1);
    expect(rawRepository.findByIdsForSessionCalls).toEqual([['a', 'b']]);
    expect(first.map((question) => question.id)).toEqual(['b', 'a', 'a']);
    expect(second.map((question) => question.id)).toEqual(['a', 'b']);
  });

  it('deduplicates published id and slug reads through the request cache wrapper', async () => {
    class CountingQuestionRepository extends FakeQuestionRepository {
      findPublishedByIdCallCount = 0;
      findPublishedBySlugCallCount = 0;

      override async findPublishedById(id: string) {
        this.findPublishedByIdCallCount += 1;
        return super.findPublishedById(id);
      }

      override async findPublishedBySlug(slug: string) {
        this.findPublishedBySlugCallCount += 1;
        return super.findPublishedBySlug(slug);
      }
    }

    const rawRepository = new CountingQuestionRepository([
      createQuestion({ id: 'question-1', slug: 'question-1' }),
    ]);
    const repository = createRequestCachedQuestionRepository(rawRepository);

    await repository.findPublishedById('question-1');
    const byId = await repository.findPublishedById('question-1');
    await repository.findPublishedBySlug('question-1');
    const bySlug = await repository.findPublishedBySlug('question-1');

    expect(rawRepository.findPublishedByIdCallCount).toBe(1);
    expect(rawRepository.findPublishedBySlugCallCount).toBe(1);
    expect(byId?.id).toBe('question-1');
    expect(bySlug?.id).toBe('question-1');
  });

  it('answers an empty session batch read without reading the repository', async () => {
    const rawRepository = new FakeQuestionRepository([]);
    const repository = createRequestCachedQuestionRepository(rawRepository);

    await expect(repository.findByIdsForSession([])).resolves.toEqual([]);
    expect(rawRepository.findByIdsForSessionCalls).toEqual([]);
  });

  it('passes candidate filters straight through without caching', async () => {
    const rawRepository = new FakeQuestionRepository([
      createQuestion({ id: 'a', slug: 'question-a', difficulty: 'easy' }),
    ]);
    const repository = createRequestCachedQuestionRepository(rawRepository);
    const filters = { tagSlugs: [], difficulties: ['easy' as const] };

    await expect(
      repository.listPublishedCandidateIds(filters),
    ).resolves.toEqual(['a']);
    await repository.listPublishedCandidateIds(filters);
    await expect(repository.countPublishedCandidateIds(filters)).resolves.toBe(
      1,
    );

    expect(rawRepository.listPublishedCandidateIdsCalls).toEqual([
      filters,
      filters,
    ]);
    expect(rawRepository.countPublishedCandidateIdsCalls).toEqual([filters]);
  });

  it('passes availability reads by id straight through', async () => {
    const rawRepository = new FakeQuestionRepository([
      createQuestion({ id: 'a', slug: 'question-a' }),
    ]);
    const repository = createRequestCachedQuestionRepository(rawRepository);

    await expect(repository.findAvailabilityByIds(['a'])).resolves.toEqual(
      new Map([['a', 'available']]),
    );
  });

  it('passes session outlines and counts by status straight through without caching', async () => {
    const question = createQuestion({ id: 'a', slug: 'question-a' });
    const rawRepository = new FakeQuestionRepository([question]);
    const repository = createRequestCachedQuestionRepository(rawRepository);
    const items = [bindingOf(question)];
    const filters = { userId: 'user-1', tagSlugs: [], difficulties: [] };

    await expect(
      repository.findOutlinesForSession(items),
    ).resolves.toMatchObject([{ id: 'a', slug: 'question-a' }]);
    await expect(
      repository.countPublishedCandidateIdsByStatus(filters),
    ).resolves.toEqual({ unanswered: 1, incorrect: 1, bookmarked: 1 });
    // The same arguments again: a saved answer can change both within one
    // request, so neither may be remembered.
    await repository.findOutlinesForSession(items);
    await repository.countPublishedCandidateIdsByStatus(filters);

    expect(rawRepository.findOutlinesForSessionCalls).toEqual([['a'], ['a']]);
    expect(rawRepository.countPublishedCandidateIdsByStatusCalls).toEqual([
      filters,
      filters,
    ]);
  });

  it('deduplicates tag list reads through the request cache wrapper', async () => {
    class CountingTagRepository extends FakeTagRepository {
      listAllCallCount = 0;

      override async listAll() {
        this.listAllCallCount += 1;
        return super.listAll();
      }
    }

    const rawRepository = new CountingTagRepository([
      createTag({ slug: 'opioids' }),
    ]);
    const repository = createRequestCachedTagRepository(rawRepository);

    await repository.listAll();
    const tags = await repository.listAll();

    expect(rawRepository.listAllCallCount).toBe(1);
    expect(tags.map((tag) => tag.slug)).toEqual(['opioids']);
  });
});
