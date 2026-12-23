import { randomUUID } from 'node:crypto';
import { inArray, TransactionRollbackError } from 'drizzle-orm';
import { afterAll, afterEach, aroundEach, describe, expect, it } from 'vitest';
import { renewalNoticeDeliveries } from '@/db/schema';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import { DrizzleRenewalNoticeDeliveryRepository } from '@/src/adapters/repositories/drizzle-renewal-notice-delivery-repository';
import type { RenewalNoticeDeliveryRepository } from '@/src/application/ports/repositories';
import type { NewRenewalNoticeDelivery } from '@/src/domain/entities';
import {
  queueReminder,
  runRenewalNoticeProviderReportContract,
} from '../shared/renewal-notice-provider-report-contract';
import {
  closeConnection,
  createIntegrationDb,
  type IntegrationSql,
} from './helpers';

const { db, sql } = createIntegrationDb();
const other = createIntegrationDb();
const hasher = new NobleSha256Hasher();
const deliveryIds: string[] = [];
const claimedAt = new Date('2026-12-22T09:00:00.000Z');
const reportedAt = new Date('2026-12-22T09:00:01.000Z');
const finishedAt = new Date('2026-12-22T09:00:02.000Z');

class TrackedRepository extends DrizzleRenewalNoticeDeliveryRepository {
  override saveQueued(input: NewRenewalNoticeDelivery) {
    deliveryIds.push(input.id);
    return super.saveQueued(input);
  }
}
const repository = new TrackedRepository(db, hasher);

afterEach(async () => {
  if (deliveryIds.length > 0) {
    await db
      .delete(renewalNoticeDeliveries)
      .where(inArray(renewalNoticeDeliveries.id, deliveryIds));
  }
  deliveryIds.length = 0;
});

afterAll(async () => {
  await closeConnection(other.sql);
  await closeConnection(sql);
});

// The stale-claim sweep is table-wide. Roll back its changes to other local
// notices along with each fixture. The two-session tests below need commits.
describe('provider reports on Postgres', () => {
  let isolated: DrizzleRenewalNoticeDeliveryRepository;
  aroundEach(async (runTest) => {
    try {
      await db.transaction(async (tx) => {
        isolated = new DrizzleRenewalNoticeDeliveryRepository(tx, hasher);
        await runTest();
        tx.rollback();
      });
    } catch (error) {
      if (!(error instanceof TransactionRollbackError)) throw error;
    }
  });

  runRenewalNoticeProviderReportContract(
    'DrizzleRenewalNoticeDeliveryRepository',
    async () => ({ repository: isolated, hasher }),
  );
});

async function backendPid(session: IntegrationSql): Promise<number> {
  const [backend] = await session<{ pid: number }[]>`
    select pg_backend_pid() as pid
  `;
  if (!backend) throw new Error('Expected a backend pid');
  return backend.pid;
}

// DEBT-414 F21: dispatch's write and the webhook's report meet on one row.
// Each case holds the first write uncommitted until the second waits on it.
describe('a report that meets the write of the send it is about', () => {
  async function noticeInFlight() {
    const id = await queueReminder({ repository, hasher });
    await repository.claim({
      id,
      attemptId: 'attempt-1',
      startedAt: claimedAt,
    });
    return { id, emailId: `email_${randomUUID()}` };
  }

  // Runs `first` in an open transaction, starts `second` on another session,
  // and commits only once `second` waits on the row.
  async function whileUncommitted<Result>(
    first: (held: RenewalNoticeDeliveryRepository) => Promise<unknown>,
    second: (waiting: RenewalNoticeDeliveryRepository) => Promise<Result>,
  ): Promise<{ value: Result } | { error: unknown }> {
    const waiterPid = await backendPid(other.sql);
    const { outcome } = await db.transaction(async (tx) => {
      await first(new DrizzleRenewalNoticeDeliveryRepository(tx, hasher));
      // Settled at once, so a failed lock-wait assertion below cannot leave
      // an unhandled rejection.
      const outcome = second(
        new DrizzleRenewalNoticeDeliveryRepository(other.db, hasher),
      ).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await expect
        .poll(
          async () => {
            const [row] = await tx.execute<{ waiting: boolean }>(
              `select pg_backend_pid() = any(pg_blocking_pids(${waiterPid})) as waiting`,
            );
            return row?.waiting;
          },
          { timeout: 2_000 },
        )
        .toBe(true);
      return { outcome };
    });
    return outcome;
  }

  async function requeueMeetsSecondBounce() {
    const { id, emailId } = await noticeInFlight();
    await repository.markOutcomeUnknown({
      id,
      attemptId: 'attempt-1',
      failureClass: 'provider_outcome_unknown',
      failureCode: 'provider_timeout',
      failedAt: finishedAt,
    });
    const retry = {
      id,
      requeuedBy: 'operator@example.com',
      requeuedAt: new Date('2026-12-24T09:00:00Z'),
      reason: 'No send found',
      expectedAttemptCount: 1,
      confirmedNoSend: true,
    };
    await repository.requeue(retry);
    await repository.claim({
      id,
      attemptId: 'attempt-2',
      startedAt: retry.requeuedAt,
    });
    const bounce = {
      deliveryId: id,
      providerEventId: emailId,
      outcome: {
        kind: 'failed',
        failureClass: 'provider_bounced',
        failureCode: 'Permanent',
      },
      observedAt: retry.requeuedAt,
    } as const;
    await repository.recordProviderOutcome(bounce);
    const second = `email_${randomUUID()}`;
    return {
      id,
      emailId,
      second,
      report: (store: RenewalNoticeDeliveryRepository) =>
        store.recordProviderOutcome({ ...bounce, providerEventId: second }),
      requeue: (store: RenewalNoticeDeliveryRepository) =>
        store.requeue({
          ...retry,
          confirmedNoSend: false,
          expectedAttemptCount: 2,
          reason: 'Mailbox fixed',
        }),
    };
  }

  it('refuses a requeue that would overwrite a concurrent second bounce', async () => {
    const { id, emailId, second, report, requeue } =
      await requeueMeetsSecondBounce();

    await expect(whileUncommitted(report, requeue)).resolves.toMatchObject({
      error: { code: 'CONFLICT' },
    });
    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'terminal_failure',
      providerEventId: emailId,
      requeueAudit: [{ otherFailedProviderEventIds: [second] }],
    });
  });

  it('remembers a concurrently repeated second bounce only once', async () => {
    const { id, second, report } = await requeueMeetsSecondBounce();

    await expect(whileUncommitted(report, report)).resolves.toEqual({
      value: 'unchanged',
    });
    await expect(repository.findById(id)).resolves.toMatchObject({
      requeueAudit: [{ otherFailedProviderEventIds: [second] }],
    });
  });

  it('takes the second bounce if requeue commits while the report waits', async () => {
    const { id, emailId, second, report, requeue } =
      await requeueMeetsSecondBounce();

    await expect(whileUncommitted(requeue, report)).resolves.toEqual({
      value: 'recorded',
    });
    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'terminal_failure',
      providerEventId: second,
      requeueAudit: [
        { priorProviderEventId: null },
        { priorProviderEventId: emailId },
      ],
    });
  });

  it('records the report when dispatch was storing the email ID first', async () => {
    const { id, emailId } = await noticeInFlight();

    await expect(
      whileUncommitted(
        (held) =>
          held.markAccepted({
            id,
            attemptId: 'attempt-1',
            providerEventId: emailId,
            completedAt: finishedAt,
          }),
        (waiting) =>
          waiting.recordProviderOutcome({
            providerEventId: emailId,
            deliveryId: id,
            outcome: {
              kind: 'failed',
              failureClass: 'provider_bounced',
              failureCode: 'Permanent',
            },
            observedAt: reportedAt,
          }),
      ),
    ).resolves.toEqual({ value: 'recorded' });

    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'terminal_failure',
      failureClass: 'provider_bounced',
      providerEventId: emailId,
    });
  });

  it('keeps the report when it was being recorded first', async () => {
    const { id, emailId } = await noticeInFlight();

    const outcome = await whileUncommitted(
      (held) =>
        held.recordProviderOutcome({
          providerEventId: emailId,
          deliveryId: id,
          outcome: { kind: 'delivered' },
          observedAt: reportedAt,
        }),
      (waiting) =>
        waiting.markAccepted({
          id,
          attemptId: 'attempt-1',
          providerEventId: emailId,
          completedAt: finishedAt,
        }),
    );

    const stored = await repository.findById(id);
    expect(stored).toMatchObject({
      status: 'delivered',
      providerEventId: emailId,
      updatedAt: reportedAt,
    });
    expect(outcome).toEqual({ value: stored });
  });
});
