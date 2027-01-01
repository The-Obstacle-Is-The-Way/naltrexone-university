// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import {
  FakeAuthGateway,
  FakeGetUserStatsUseCase,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import type { UserStatsOutput } from '@/src/application/use-cases';
import { CheckEntitlementUseCase } from '@/src/application/use-cases/check-entitlement';
import type { User } from '@/src/domain/entities';
import { createSubscription, createUser } from '@/src/domain/test-helpers';
import { getUserStats, type StatsControllerDeps } from './stats-controller';

type StatsControllerTestDeps = StatsControllerDeps & {
  getUserStatsUseCase: FakeGetUserStatsUseCase;
  _fixtures: {
    userId: string;
  };
};

function createDeps(overrides?: {
  user?: User | null;
  isEntitled?: boolean;
  useCaseOutput?: UserStatsOutput;
  useCaseThrows?: unknown;
}): StatsControllerTestDeps {
  const user = overrides?.user === undefined ? createUser() : overrides.user;
  const userId = user?.id ?? crypto.randomUUID();

  const authGateway = new FakeAuthGateway(user);
  const now = () => new Date('2026-02-01T00:00:00Z');

  const subscriptionRepository = new FakeSubscriptionRepository(
    overrides?.isEntitled === false
      ? []
      : [
          createSubscription({
            userId,
            status: 'active',
            currentPeriodEnd: new Date('2026-12-31T00:00:00Z'),
          }),
        ],
  );

  const checkEntitlementUseCase = new CheckEntitlementUseCase(
    subscriptionRepository,
    now,
  );

  const getUserStatsUseCase = new FakeGetUserStatsUseCase(
    overrides?.useCaseOutput ?? {
      totalAnswered: 0,
      accuracyOverall: 0,
      scoredOverall: 0,
      unscoredQuestionsOverall: 0,
      answeredLast7Days: 0,
      accuracyLast7Days: 0,
      scoredLast7Days: 0,
      unscoredQuestionsLast7Days: 0,
      currentStreakDays: 0,
      recentActivity: [],
    },
    overrides?.useCaseThrows,
  );

  return {
    authGateway,
    checkEntitlementUseCase,
    getUserStatsUseCase,
    _fixtures: {
      userId,
    },
  };
}

describe('stats-controller', () => {
  describe('getUserStats', () => {
    it('returns VALIDATION_ERROR when input is invalid', async () => {
      const deps = createDeps();

      // @ts-expect-error This request has no fields.
      const result = await getUserStats({ extra: true }, deps);

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
      expect(deps.getUserStatsUseCase.inputs).toEqual([]);
    });

    it('returns UNAUTHENTICATED when unauthenticated', async () => {
      const deps = createDeps({ user: null });

      const result = await getUserStats({}, deps);

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
      expect(deps.getUserStatsUseCase.inputs).toEqual([]);
    });

    it('returns UNSUBSCRIBED when not entitled', async () => {
      const deps = createDeps({ isEntitled: false });

      const result = await getUserStats({}, deps);

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNSUBSCRIBED' },
      });
      expect(deps.getUserStatsUseCase.inputs).toEqual([]);
    });

    it('returns OK when use case succeeds', async () => {
      const deps = createDeps();

      const result = await getUserStats({}, deps);

      expect(result).toMatchObject({ ok: true });
      expect(deps.getUserStatsUseCase.inputs).toEqual([
        { userId: deps._fixtures.userId },
      ]);
    });

    it('returns INTERNAL_ERROR when use case throws ApplicationError', async () => {
      const deps = createDeps({
        useCaseThrows: new ApplicationError('INTERNAL_ERROR', 'boom'),
      });

      const result = await getUserStats({}, deps);

      expect(result).toEqual({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
      });
      expect(JSON.stringify(result)).not.toContain('boom');
    });

    it('returns OK when deps are loaded from the container', async () => {
      const deps = createDeps();

      const result = await getUserStats({}, undefined, {
        loadContainer: async () => ({
          createStatsControllerDeps: () => deps,
        }),
      });

      expect(result.ok).toBe(true);
    });
  });
});
