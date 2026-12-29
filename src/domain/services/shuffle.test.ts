import { describe, expect, it } from 'vitest';
import { createQuestionSeed, createSeed, shuffleWithSeed } from './shuffle';

describe('shuffleWithSeed', () => {
  it('is deterministic for same seed', () => {
    const items = [1, 2, 3, 4, 5];
    const result1 = shuffleWithSeed(items, 12345);
    const result2 = shuffleWithSeed(items, 12345);
    expect(result1).toEqual(result2);
  });

  // Learners see their choices in this order on every visit, so a change to the
  // generator that moves them must fail here, even if it stays deterministic.
  it.each([
    { seed: 1, order: ['e', 'c', 'b', 'a', 'd'] },
    { seed: 7, order: ['d', 'b', 'c', 'e', 'a'] },
  ])('keeps the order seed $seed has always given', ({ seed, order }) => {
    expect(shuffleWithSeed(['a', 'b', 'c', 'd', 'e'], seed)).toEqual(order);
  });

  it('differs for different seeds', () => {
    const items = [1, 2, 3, 4, 5];
    const result1 = shuffleWithSeed(items, 111);
    const result2 = shuffleWithSeed(items, 222);
    expect(result1).not.toEqual(result2);
  });

  it('contains all original items', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    const result = shuffleWithSeed(items, 999);
    expect(new Set(result)).toEqual(new Set(items));
  });

  it('handles empty array', () => {
    expect(shuffleWithSeed([], 123)).toEqual([]);
  });
});

describe('createSeed', () => {
  it('is deterministic for same inputs', () => {
    expect(createSeed('user-1', 123)).toBe(createSeed('user-1', 123));
  });

  it('differs for different inputs', () => {
    expect(createSeed('user-1', 123)).not.toBe(createSeed('user-2', 123));
    expect(createSeed('user-1', 123)).not.toBe(createSeed('user-1', 456));
  });

  it('never returns a negative number for int32 MIN_VALUE hash', () => {
    const userId = String.fromCharCode(22728, 4, 16, 30);
    expect(createSeed(userId, 0)).toBe(2_147_483_648);
  });
});

describe('createQuestionSeed', () => {
  it('produces consistent seed for same userId and questionId', () => {
    const seed1 = createQuestionSeed('user-1', 'question-1');
    const seed2 = createQuestionSeed('user-1', 'question-1');
    expect(seed1).toBe(seed2);
  });

  it('produces different seeds for different userIds', () => {
    const seed1 = createQuestionSeed('user-1', 'question-1');
    const seed2 = createQuestionSeed('user-2', 'question-1');
    expect(seed1).not.toBe(seed2);
  });

  it('produces different seeds for different questionIds', () => {
    const seed1 = createQuestionSeed('user-1', 'question-1');
    const seed2 = createQuestionSeed('user-1', 'question-2');
    expect(seed1).not.toBe(seed2);
  });
});
