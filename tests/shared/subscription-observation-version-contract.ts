import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  SubscriptionRepository,
  SubscriptionUpsertInput,
} from '@/src/application/ports/repositories';

export const SUBSCRIPTION_REPOSITORY_CONTRACT_METHODS = [
  'findByUserId',
  'findExternalSubscriptionIdByUserId',
  'findObservationVersionByUserId',
  'findByExternalSubscriptionId',
  'upsert',
] as const satisfies readonly (keyof SubscriptionRepository)[];

type MissingSubscriptionRepositoryContractMethod = Exclude<
  keyof SubscriptionRepository,
  (typeof SUBSCRIPTION_REPOSITORY_CONTRACT_METHODS)[number]
>;

const allSubscriptionRepositoryMethodsAreNamed: MissingSubscriptionRepositoryContractMethod extends never
  ? true
  : false = true;
void allSubscriptionRepositoryMethodsAreNamed;

export type SubscriptionObservationVersionContractRepository =
  SubscriptionRepository;

export type SubscriptionObservationVersionContractHarness = {
  repository: SubscriptionObservationVersionContractRepository;
  userId: string;
  externalSubscriptionId(label: string): string;
};

type ContractScenario = {
  name: string;
  run(harness: SubscriptionObservationVersionContractHarness): Promise<void>;
};

function createUpsertInput(
  harness: SubscriptionObservationVersionContractHarness,
  externalSubscriptionId: string,
  expectedVersion: number | null,
  overrides: Partial<SubscriptionUpsertInput> = {},
): SubscriptionUpsertInput {
  return {
    userId: harness.userId,
    externalSubscriptionId,
    plan: 'monthly',
    status: 'active',
    currentPeriodEnd: new Date('2030-01-01T00:00:00.000Z'),
    cancelAtPeriodEnd: false,
    startedAt: new Date('2029-01-24T15:00:00.000Z'),
    billingCycleAnchor: new Date('2029-01-31T15:00:00.000Z'),
    expectedVersion,
    ...overrides,
  };
}

export const subscriptionObservationVersionContractScenarios: readonly ContractScenario[] =
  [
    {
      name: 'starts a first persisted observation at version 1',
      async run(harness) {
        const externalSubscriptionId = harness.externalSubscriptionId('insert');

        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBeNull();
        await expect(
          harness.repository.upsert(
            createUpsertInput(harness, externalSubscriptionId, null),
          ),
        ).resolves.toEqual({ persisted: true });
        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBe(1);
      },
    },
    {
      name: 'finds the external subscription id mapped to a user',
      async run(harness) {
        const externalSubscriptionId =
          harness.externalSubscriptionId('lookup_by_user');

        await expect(
          harness.repository.findExternalSubscriptionIdByUserId(harness.userId),
        ).resolves.toBeNull();
        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, null),
        );

        let unmatchedUserId = randomUUID();
        while (unmatchedUserId === harness.userId) {
          unmatchedUserId = randomUUID();
        }
        await expect(
          harness.repository.findExternalSubscriptionIdByUserId(
            unmatchedUserId,
          ),
        ).resolves.toBeNull();
        await expect(
          harness.repository.findExternalSubscriptionIdByUserId(harness.userId),
        ).resolves.toBe(externalSubscriptionId);
      },
    },
    {
      name: 'finds a subscription by its external subscription id',
      async run(harness) {
        const externalSubscriptionId =
          harness.externalSubscriptionId('lookup_by_external');

        await expect(
          harness.repository.findByExternalSubscriptionId(
            externalSubscriptionId,
          ),
        ).resolves.toBeNull();
        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, null),
        );

        const unmatchedExternalSubscriptionId = harness.externalSubscriptionId(
          'lookup_by_external_unmatched',
        );
        if (unmatchedExternalSubscriptionId === externalSubscriptionId) {
          throw new Error(
            'Contract harness must produce distinct external subscription IDs',
          );
        }
        await expect(
          harness.repository.findByExternalSubscriptionId(
            unmatchedExternalSubscriptionId,
          ),
        ).resolves.toBeNull();
        await expect(
          harness.repository.findByExternalSubscriptionId(
            externalSubscriptionId,
          ),
        ).resolves.toMatchObject({
          userId: harness.userId,
          plan: 'monthly',
          status: 'active',
        });
      },
    },
    {
      name: 'increments the observation version on update',
      async run(harness) {
        const externalSubscriptionId = harness.externalSubscriptionId('update');
        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, null),
        );

        await expect(
          harness.repository.upsert(
            createUpsertInput(harness, externalSubscriptionId, 1, {
              plan: 'annual',
              status: 'pastDue',
              currentPeriodEnd: new Date('2031-01-01T00:00:00.000Z'),
              cancelAtPeriodEnd: true,
            }),
          ),
        ).resolves.toEqual({ persisted: true });
        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBe(2);
        await expect(
          harness.repository.findByUserId(harness.userId),
        ).resolves.toMatchObject({
          plan: 'annual',
          status: 'pastDue',
          currentPeriodEnd: new Date('2031-01-01T00:00:00.000Z'),
          cancelAtPeriodEnd: true,
        });
      },
    },
    {
      name: 'increments the observation version on a successful no-op write',
      async run(harness) {
        const externalSubscriptionId = harness.externalSubscriptionId('no_op');
        const input = createUpsertInput(harness, externalSubscriptionId, null);
        await harness.repository.upsert(input);

        await expect(
          harness.repository.upsert({ ...input, expectedVersion: 1 }),
        ).resolves.toEqual({ persisted: true });
        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBe(2);
      },
    },
    {
      // BUG-390: a declined write moves the version too, so a writer that
      // read Stripe before it must read Stripe again. It changes nothing else.
      name: 'moves only the version when the write guard rejects',
      async run(harness) {
        const currentSubscriptionId =
          harness.externalSubscriptionId('guard_current');
        await harness.repository.upsert(
          createUpsertInput(harness, currentSubscriptionId, null),
        );
        const before = await harness.repository.findByUserId(harness.userId);

        const supersededSubscriptionId =
          harness.externalSubscriptionId('guard_superseded');
        await expect(
          harness.repository.upsert(
            createUpsertInput(harness, supersededSubscriptionId, 1, {
              status: 'canceled',
              currentPeriodEnd: new Date('2025-01-01T00:00:00.000Z'),
            }),
          ),
        ).resolves.toMatchObject({
          persisted: false,
          reason: 'write_guard_rejected',
          current: {
            userId: harness.userId,
            status: 'active',
          },
        });
        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBe(2);
        await expect(
          harness.repository.findByUserId(harness.userId),
        ).resolves.toEqual(before);
        await expect(
          harness.repository.findExternalSubscriptionIdByUserId(harness.userId),
        ).resolves.toBe(currentSubscriptionId);
      },
    },
    {
      // BUG-390: the older read of a subscription whose newer state was
      // declined. Stored, it would rank above the row it was declined for.
      name: 'refuses a write whose version predates a declined write',
      async run(harness) {
        const currentSubscriptionId = harness.externalSubscriptionId(
          'declined_fence_current',
        );
        await harness.repository.upsert(
          createUpsertInput(harness, currentSubscriptionId, null),
        );
        const laterSubscriptionId = harness.externalSubscriptionId(
          'declined_fence_later',
        );
        await harness.repository.upsert(
          createUpsertInput(harness, laterSubscriptionId, 1, {
            status: 'canceled',
          }),
        );

        await expect(
          harness.repository.upsert(
            createUpsertInput(harness, laterSubscriptionId, 1, {
              currentPeriodEnd: new Date('2030-02-01T00:00:00.000Z'),
            }),
          ),
        ).resolves.toEqual({
          persisted: false,
          reason: 'version_conflict',
        });
        await expect(
          harness.repository.findExternalSubscriptionIdByUserId(harness.userId),
        ).resolves.toBe(currentSubscriptionId);
      },
    },
    {
      // BUG-343 option 5: the webhook alerts when the guard keeps the stored
      // subscription over one that is also entitled, so a lower-ranked
      // entitled competitor must be refused the same way on both halves.
      name: 'keeps the stored subscription over a lower-ranked entitled competitor',
      async run(harness) {
        const storedSubscriptionId = harness.externalSubscriptionId(
          'guard_entitled_stored',
        );
        await harness.repository.upsert(
          createUpsertInput(harness, storedSubscriptionId, null, {
            currentPeriodEnd: new Date('2030-02-01T00:00:00.000Z'),
          }),
        );

        const competitorSubscriptionId = harness.externalSubscriptionId(
          'guard_entitled_competitor',
        );
        await expect(
          harness.repository.upsert(
            createUpsertInput(harness, competitorSubscriptionId, 1, {
              currentPeriodEnd: new Date('2030-01-01T00:00:00.000Z'),
            }),
          ),
        ).resolves.toMatchObject({
          persisted: false,
          reason: 'write_guard_rejected',
          current: {
            userId: harness.userId,
            status: 'active',
            currentPeriodEnd: new Date('2030-02-01T00:00:00.000Z'),
          },
        });
        await expect(
          harness.repository.findExternalSubscriptionIdByUserId(harness.userId),
        ).resolves.toBe(storedSubscriptionId);
      },
    },
    {
      name: 'rejects a stale expected version without mutating state',
      async run(harness) {
        const externalSubscriptionId = harness.externalSubscriptionId('stale');
        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, null),
        );
        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, 1, {
            currentPeriodEnd: new Date('2031-01-01T00:00:00.000Z'),
          }),
        );

        await expect(
          harness.repository.upsert(
            createUpsertInput(harness, externalSubscriptionId, 1, {
              status: 'canceled',
              currentPeriodEnd: new Date('2025-01-01T00:00:00.000Z'),
            }),
          ),
        ).resolves.toEqual({
          persisted: false,
          reason: 'version_conflict',
        });
        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBe(2);
        await expect(
          harness.repository.findByUserId(harness.userId),
        ).resolves.toMatchObject({
          status: 'active',
          currentPeriodEnd: new Date('2031-01-01T00:00:00.000Z'),
        });
      },
    },
    {
      name: 'reports a version conflict before consulting the write guard',
      async run(harness) {
        const currentSubscriptionId =
          harness.externalSubscriptionId('ordering_current');
        await harness.repository.upsert(
          createUpsertInput(harness, currentSubscriptionId, null),
        );

        await expect(
          harness.repository.upsert(
            createUpsertInput(
              harness,
              harness.externalSubscriptionId('ordering_superseded'),
              0,
              {
                status: 'canceled',
                currentPeriodEnd: new Date('2025-01-01T00:00:00.000Z'),
              },
            ),
          ),
        ).resolves.toEqual({
          persisted: false,
          reason: 'version_conflict',
        });
        await expect(
          harness.repository.findObservationVersionByUserId(harness.userId),
        ).resolves.toBe(1);
      },
    },
    {
      // DEBT-414 F02: the yearly reminder for a monthly plan is located from
      // the service start and the billing anchor, so both are stored and
      // replaced by each later observation.
      name: 'stores the service start and billing anchor of each observation',
      async run(harness) {
        const externalSubscriptionId = harness.externalSubscriptionId('anchor');
        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, null),
        );

        await expect(
          harness.repository.findByUserId(harness.userId),
        ).resolves.toMatchObject({
          startedAt: new Date('2029-01-24T15:00:00.000Z'),
          billingCycleAnchor: new Date('2029-01-31T15:00:00.000Z'),
        });

        await harness.repository.upsert(
          createUpsertInput(harness, externalSubscriptionId, 1, {
            billingCycleAnchor: new Date('2029-03-15T15:00:00.000Z'),
          }),
        );

        await expect(
          harness.repository.findByExternalSubscriptionId(
            externalSubscriptionId,
          ),
        ).resolves.toMatchObject({
          startedAt: new Date('2029-01-24T15:00:00.000Z'),
          billingCycleAnchor: new Date('2029-03-15T15:00:00.000Z'),
        });
      },
    },
  ];

export function runSubscriptionObservationVersionContract(
  adapterName: string,
  createHarness: () => Promise<SubscriptionObservationVersionContractHarness>,
): void {
  describe(`${adapterName} subscription observation-version contract`, () => {
    it.each(subscriptionObservationVersionContractScenarios)(
      '$name',
      async (scenario) => {
        await scenario.run(await createHarness());
      },
    );
  });
}
