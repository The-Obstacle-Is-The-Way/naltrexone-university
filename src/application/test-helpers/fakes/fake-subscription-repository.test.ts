import { describe, expect, it } from 'vitest';
import type { SubscriptionUpsertInput } from '@/src/application/ports/repositories';
import { FakeSubscriptionRepository } from './fake-subscription-repository';

function makeUpsertInput(
  overrides: Partial<SubscriptionUpsertInput> = {},
): SubscriptionUpsertInput {
  return {
    userId: 'user_1',
    externalSubscriptionId: 'sub_123',
    plan: 'monthly',
    status: 'active',
    currentPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
    cancelAtPeriodEnd: false,
    startedAt: new Date('2026-01-22T00:00:00.000Z'),
    billingCycleAnchor: new Date('2026-02-01T00:00:00.000Z'),
    expectedVersion: null,
    ...overrides,
  };
}

describe('FakeSubscriptionRepository', () => {
  describe('upsert', () => {
    it('stores a subscription and supports lookup by userId', async () => {
      const repo = new FakeSubscriptionRepository();

      await repo.upsert(makeUpsertInput());

      await expect(repo.findByUserId('user_1')).resolves.toMatchObject({
        userId: 'user_1',
        plan: 'monthly',
        status: 'active',
      });
    });

    it('stores a subscription and supports lookup by externalSubscriptionId', async () => {
      const repo = new FakeSubscriptionRepository();

      await repo.upsert(makeUpsertInput());

      await expect(
        repo.findByExternalSubscriptionId('sub_123'),
      ).resolves.toMatchObject({
        userId: 'user_1',
      });
    });

    it('returns the external subscription id for a locally owned subscription', async () => {
      const repo = new FakeSubscriptionRepository();

      await repo.upsert(makeUpsertInput());

      await expect(
        repo.findExternalSubscriptionIdByUserId('user_1'),
      ).resolves.toBe('sub_123');
      await expect(
        repo.findExternalSubscriptionIdByUserId('user_missing'),
      ).resolves.toBeNull();
    });

    it('throws typed user_missing without writing when the local user is missing', async () => {
      const repo = new FakeSubscriptionRepository();
      repo.markUserMissing('user_1');

      await expect(repo.upsert(makeUpsertInput())).rejects.toMatchObject({
        name: 'SubscriptionUserMissingError',
        reason: 'user_missing',
        userId: 'user_1',
      });
      await expect(repo.findByUserId('user_1')).resolves.toBeNull();
      await expect(
        repo.findByExternalSubscriptionId('sub_123'),
      ).resolves.toBeNull();
    });

    it('removes existing mappings and restores missing-user state from a snapshot', async () => {
      const repo = new FakeSubscriptionRepository();
      await repo.upsert(makeUpsertInput());
      repo.markUserMissing('user_1');
      const snapshot = repo.snapshot();
      const restoredRepo = new FakeSubscriptionRepository();

      restoredRepo.restore(snapshot);

      await expect(restoredRepo.findByUserId('user_1')).resolves.toBeNull();
      await expect(
        restoredRepo.findByExternalSubscriptionId('sub_123'),
      ).resolves.toBeNull();
      await expect(
        restoredRepo.findObservationVersionByUserId('user_1'),
      ).resolves.toBeNull();
      await expect(
        restoredRepo.upsert(makeUpsertInput()),
      ).rejects.toMatchObject({
        name: 'SubscriptionUserMissingError',
        reason: 'user_missing',
        userId: 'user_1',
      });
    });

    it('replaces externalSubscriptionId for the same user on re-upsert', async () => {
      const repo = new FakeSubscriptionRepository();

      await repo.upsert(makeUpsertInput());
      await repo.upsert(
        makeUpsertInput({
          expectedVersion: 1,
          externalSubscriptionId: 'sub_456',
          plan: 'annual',
          status: 'active',
          currentPeriodEnd: new Date('2027-01-31T00:00:00.000Z'),
          cancelAtPeriodEnd: true,
        }),
      );

      await expect(
        repo.findByExternalSubscriptionId('sub_123'),
      ).resolves.toBeNull();
      await expect(
        repo.findByExternalSubscriptionId('sub_456'),
      ).resolves.toMatchObject({
        userId: 'user_1',
      });
    });

    it('does not replace a current entitled row with a superseded terminal subscription', async () => {
      const now = new Date('2026-06-12T00:00:00.000Z');
      const repo = new FakeSubscriptionRepository([], () => now);

      await repo.upsert(
        makeUpsertInput({
          externalSubscriptionId: 'sub_current',
          status: 'active',
          currentPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
        }),
      );
      const write = await repo.upsert(
        makeUpsertInput({
          expectedVersion: 1,
          externalSubscriptionId: 'sub_superseded',
          status: 'canceled',
          currentPeriodEnd: new Date('2026-01-31T00:00:00.000Z'),
        }),
      );

      expect(write).toMatchObject({
        persisted: false,
        current: {
          userId: 'user_1',
          status: 'active',
        },
      });
      await expect(
        repo.findByExternalSubscriptionId('sub_current'),
      ).resolves.toMatchObject({
        userId: 'user_1',
        status: 'active',
      });
      await expect(
        repo.findByExternalSubscriptionId('sub_superseded'),
      ).resolves.toBeNull();
    });

    it('keeps legitimate same-subscription terminal transitions', async () => {
      const now = new Date('2026-06-12T00:00:00.000Z');
      const repo = new FakeSubscriptionRepository([], () => now);

      await repo.upsert(
        makeUpsertInput({
          externalSubscriptionId: 'sub_current',
          status: 'active',
          currentPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
        }),
      );
      const write = await repo.upsert(
        makeUpsertInput({
          expectedVersion: 1,
          externalSubscriptionId: 'sub_current',
          status: 'canceled',
          currentPeriodEnd: new Date('2026-01-31T00:00:00.000Z'),
        }),
      );

      expect(write).toEqual({ persisted: true });
      await expect(
        repo.findByExternalSubscriptionId('sub_current'),
      ).resolves.toMatchObject({
        userId: 'user_1',
        status: 'canceled',
      });
    });

    it('uses the injected clock when deciding whether the stored row is current', async () => {
      const now = new Date('2026-06-12T00:00:00.000Z');
      const repo = new FakeSubscriptionRepository([], () => now);

      await repo.upsert(
        makeUpsertInput({
          externalSubscriptionId: 'sub_current',
          status: 'active',
          currentPeriodEnd: new Date('2026-06-13T00:00:00.000Z'),
        }),
      );
      const write = await repo.upsert(
        makeUpsertInput({
          expectedVersion: 1,
          externalSubscriptionId: 'sub_superseded',
          status: 'canceled',
          currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
        }),
      );

      expect(write).toMatchObject({
        persisted: false,
        current: {
          userId: 'user_1',
          status: 'active',
        },
      });
      await expect(repo.findByUserId('user_1')).resolves.toMatchObject({
        status: 'active',
        currentPeriodEnd: new Date('2026-06-13T00:00:00.000Z'),
      });
    });

    it('applies the guard to constructor-seeded rows with external subscription ids', async () => {
      const now = new Date('2026-06-12T00:00:00.000Z');
      const repo = new FakeSubscriptionRepository(
        [
          {
            subscription: {
              id: 'sub-row-1',
              userId: 'user_1',
              plan: 'monthly',
              status: 'active',
              currentPeriodEnd: new Date('2026-06-13T00:00:00.000Z'),
              cancelAtPeriodEnd: false,
              startedAt: null,
              billingCycleAnchor: null,
              createdAt: now,
              updatedAt: now,
            },
            externalSubscriptionId: 'sub_current',
          },
        ],
        () => now,
      );

      const write = await repo.upsert(
        makeUpsertInput({
          expectedVersion: 0,
          externalSubscriptionId: 'sub_superseded',
          status: 'canceled',
          currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
        }),
      );

      expect(write).toMatchObject({
        persisted: false,
        current: {
          userId: 'user_1',
          status: 'active',
        },
      });
      await expect(
        repo.findByExternalSubscriptionId('sub_current'),
      ).resolves.toMatchObject({
        userId: 'user_1',
        status: 'active',
      });
      await expect(
        repo.findByExternalSubscriptionId('sub_superseded'),
      ).resolves.toBeNull();
    });

    it('stores a cloned subscription so caller-owned dates cannot mutate fake state', async () => {
      const repo = new FakeSubscriptionRepository();
      const currentPeriodEnd = new Date('2026-12-31T00:00:00.000Z');

      await repo.upsert(makeUpsertInput({ currentPeriodEnd }));

      currentPeriodEnd.setUTCFullYear(1999);

      await expect(repo.findByUserId('user_1')).resolves.toMatchObject({
        currentPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
      });
    });
  });

  // A database returns a fresh row on every read, so a caller that edits what
  // it read changes nothing stored. The shared contract's "changes nothing
  // else" check on a declined write relies on that (BUG-390).
  it('returns copies, so editing a read subscription leaves the stored one unchanged', async () => {
    const repo = new FakeSubscriptionRepository();
    await repo.upsert(makeUpsertInput());

    const byUser = await repo.findByUserId('user_1');
    const byExternal = await repo.findByExternalSubscriptionId('sub_123');
    if (!byUser || !byExternal) throw new Error('expected a stored row');
    byUser.currentPeriodEnd.setUTCFullYear(2020);
    byExternal.billingCycleAnchor?.setUTCFullYear(2020);

    await expect(repo.findByUserId('user_1')).resolves.toMatchObject({
      currentPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
      billingCycleAnchor: new Date('2026-02-01T00:00:00.000Z'),
    });
  });

  it('throws CONFLICT when an externalSubscriptionId is reused for a different user', async () => {
    const repo = new FakeSubscriptionRepository();

    await repo.upsert(makeUpsertInput());

    await expect(
      repo.upsert(
        makeUpsertInput({
          userId: 'user_2',
        }),
      ),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'External subscription id is already mapped to a different user',
    });
  });

  it('restores repository state from a snapshot', async () => {
    const repo = new FakeSubscriptionRepository(
      [],
      () => new Date('2027-02-01T00:00:00.000Z'),
    );

    await expect(repo.upsert(makeUpsertInput())).resolves.toEqual({
      persisted: true,
    });

    const snapshot = repo.snapshot();

    await expect(
      repo.upsert(
        makeUpsertInput({
          expectedVersion: 1,
          externalSubscriptionId: 'sub_456',
          plan: 'annual',
          status: 'active',
          currentPeriodEnd: new Date('2028-01-31T00:00:00.000Z'),
          cancelAtPeriodEnd: true,
        }),
      ),
    ).resolves.toEqual({ persisted: true });

    await expect(
      repo.findByExternalSubscriptionId('sub_123'),
    ).resolves.toBeNull();
    await expect(
      repo.findByExternalSubscriptionId('sub_456'),
    ).resolves.toMatchObject({
      userId: 'user_1',
      plan: 'annual',
      status: 'active',
    });
    await expect(repo.findObservationVersionByUserId('user_1')).resolves.toBe(
      2,
    );

    repo.restore(snapshot);

    await expect(
      repo.findByExternalSubscriptionId('sub_123'),
    ).resolves.toMatchObject({
      userId: 'user_1',
      plan: 'monthly',
      status: 'active',
    });
    await expect(repo.findObservationVersionByUserId('user_1')).resolves.toBe(
      1,
    );
    await expect(
      repo.findByExternalSubscriptionId('sub_456'),
    ).resolves.toBeNull();
  });
});
