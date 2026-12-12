import { describe, expect, it } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import { describeRejections } from './describe-rejections';

const fulfilled = (value: unknown): PromiseSettledResult<unknown> => ({
  status: 'fulfilled',
  value,
});

const rejected = (reason: unknown): PromiseSettledResult<unknown> => ({
  status: 'rejected',
  reason,
});

describe('describeRejections', () => {
  it('describes nothing when every result is fulfilled', () => {
    expect(describeRejections([fulfilled('a'), fulfilled('b')])).toEqual([]);
  });

  it('names the SQLSTATE of the driver error a mapped error wraps', () => {
    const deadlockVictim = new ApplicationError(
      'INTERNAL_ERROR',
      'Failed to ensure user row',
      undefined,
      {
        cause: Object.assign(new Error('deadlock detected'), { code: '40P01' }),
      },
    );

    expect(
      describeRejections([fulfilled('a'), rejected(deadlockVictim)]),
    ).toEqual(['ApplicationError: Failed to ensure user row [SQLSTATE 40P01]']);
  });

  it('says none for a rejection that carries no database error', () => {
    const conflict = new ApplicationError(
      'CONFLICT',
      'User could not be upserted due to a uniqueness constraint',
    );

    expect(describeRejections([rejected(conflict)])).toEqual([
      'ApplicationError: User could not be upserted due to a uniqueness constraint [SQLSTATE none]',
    ]);
  });
});
