import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { renewalNoticeDeliveries } from '@/db/schema';
import { runRequeueRenewalNotice } from '@/scripts/operations/requeue-renewal-notice';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import { DrizzleRenewalNoticeDeliveryRepository } from '@/src/adapters/repositories/drizzle-renewal-notice-delivery-repository';
import type { RenewalNoticeDeliveryRepository } from '@/src/application/ports/repositories';
import {
  createTransactionalEmailPayloadSnapshot,
  getRenewalNoticeProviderIdempotencyKey,
} from '@/src/application/shared/transactional-email-payload';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakeRenewalNoticeDeliveryRepository,
  FakeTransactionalEmailGateway,
} from '@/src/application/test-helpers/fakes';
import { createMatchingRenewalNoticeTargets } from '@/src/application/test-helpers/renewal-notice-targets';
import { DispatchRenewalNoticeDeliveryUseCase } from '@/src/application/use-cases/dispatch-renewal-notice-delivery';
import { RequeueRenewalNoticeDeliveryUseCase } from '@/src/application/use-cases/requeue-renewal-notice-delivery';
import type { RenewalNoticeDeliveryStatus } from '@/src/domain/entities';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { closeConnection, createIntegrationDb } from './helpers';

// DEBT-414 F23: the operator script, run with its production wiring against
// real Postgres, is the supported way to requeue a quarantined notice.

const { db, sql } = createIntegrationDb();
const hasher = new NobleSha256Hasher();
const repository = new DrizzleRenewalNoticeDeliveryRepository(db, hasher);
const deliveryIds: string[] = [];
const now = new Date('2026-10-18T12:00:00.000Z');
const OPERATOR = 'operator@example.com';

afterEach(async () => {
  vi.restoreAllMocks();
  if (deliveryIds.length > 0) {
    await db
      .delete(renewalNoticeDeliveries)
      .where(inArray(renewalNoticeDeliveries.id, deliveryIds));
  }
  deliveryIds.length = 0;
});

afterAll(async () => {
  await closeConnection(sql);
});

async function quarantinedDelivery(
  status: Extract<
    RenewalNoticeDeliveryStatus,
    'outcome_unknown' | 'terminal_failure'
  >,
  targetRepository: RenewalNoticeDeliveryRepository = repository,
): Promise<string> {
  const id = randomUUID();
  deliveryIds.push(id);
  const payload = createTransactionalEmailPayloadSnapshot(
    {
      from: 'Addiction Boards <notices@addictionboards.com>',
      to: `subscriber-${id}@example.com`,
      replyTo: 'support@addictionboards.com',
      subject: 'Annual subscription reminder',
      html: '<p>Annual subscription reminder</p>',
      text: 'Annual subscription reminder',
    },
    hasher,
  );
  await targetRepository.saveQueued({
    id,
    noticeKind: 'annual_reminder',
    consentRecordId: null,
    externalSubscriptionId: `sub_${id}`,
    applicableAt: new Date('2027-10-18T12:00:00.000Z'),
    disclosureVersion: '2026-08-05',
    destination: `subscriber-${id}@example.com`,
    providerIdempotencyKey: getRenewalNoticeProviderIdempotencyKey(id),
    payloadSnapshot: payload.snapshot,
    payloadHash: payload.hash,
  });
  await targetRepository.claim({ id, attemptId: 'attempt-1', startedAt: now });
  const failure = {
    id,
    attemptId: 'attempt-1',
    failedAt: now,
  };
  if (status === 'outcome_unknown') {
    await targetRepository.markOutcomeUnknown({
      ...failure,
      failureClass: 'provider_outcome_unknown',
      failureCode: 'provider_timeout',
    });
  } else {
    await targetRepository.markTerminalFailure({
      ...failure,
      failureClass: 'provider_terminal_failure',
      failureCode: 'validation_error',
    });
  }
  return id;
}

// Holds the next requeue between reading the row and updating it.
function pauseAfterNextRead() {
  const read = createDeferred<void>();
  const resume = createDeferred<void>();
  const originalRead =
    DrizzleRenewalNoticeDeliveryRepository.prototype.findById;
  vi.spyOn(
    DrizzleRenewalNoticeDeliveryRepository.prototype,
    'findById',
  ).mockImplementationOnce(async function (
    this: DrizzleRenewalNoticeDeliveryRepository,
    deliveryId,
  ) {
    const snapshot = await originalRead.call(this, deliveryId);
    read.resolve(undefined);
    await resume.promise;
    return snapshot;
  });
  return { read, resume };
}

function runScript(argv: string[]) {
  const output = new PassThrough();
  return runRequeueRenewalNotice({
    argv,
    env: { ...process.env, RENEWAL_NOTICE_OPERATOR: OPERATOR },
    output,
    errorOutput: output,
    now: () => now,
  });
}

describe('requeue-renewal-notice script', () => {
  it('preserves an audit entry written before inspected attempt counts existed', async () => {
    const id = await quarantinedDelivery('outcome_unknown');
    const legacyEntry = {
      reason: 'Provider checked before the command recorded attempt counts',
      requeuedAt: now.toISOString(),
      requeuedBy: 'earlier@example.com',
      confirmedNoSend: true,
      priorStatus: 'outcome_unknown' as const,
    };
    await repository.requeue({
      id,
      expectedAttemptCount: 1,
      reason: legacyEntry.reason,
      requeuedBy: legacyEntry.requeuedBy,
      requeuedAt: now,
      confirmedNoSend: true,
    });
    await repository.claim({ id, attemptId: 'attempt-2', startedAt: now });
    await repository.markOutcomeUnknown({
      id,
      attemptId: 'attempt-2',
      failedAt: now,
      failureClass: 'provider_outcome_unknown',
      failureCode: 'provider_timeout',
    });
    // This is the JSON shape persisted before inspected counts were recorded.
    await db
      .update(renewalNoticeDeliveries)
      .set({ requeueAudit: [legacyEntry] })
      .where(eq(renewalNoticeDeliveries.id, id));

    await runScript([
      '--delivery-id',
      id,
      '--expected-attempt-count',
      '2',
      '--reason',
      'Provider checked the current attempt',
      '--confirmed-no-send',
    ]);

    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'queued',
      requeueAudit: [
        legacyEntry,
        {
          reason: 'Provider checked the current attempt',
          priorAttemptCount: 2,
          requeuedBy: OPERATOR,
        },
      ],
    });
  });

  it.each([
    ['outcome_unknown', 'Postgres'],
    ['terminal_failure', 'Postgres'],
    ['outcome_unknown', 'fake'],
    ['terminal_failure', 'fake'],
  ] as const)(
    'refuses evidence inspected before a newer %s attempt existed (%s)',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/requeue-renewal-notice.integration.test.ts',
          title:
            'refuses evidence inspected before a newer %s attempt existed (%s)',
        },
      },
    },
    async (status, backend) => {
      const targetRepository =
        backend === 'Postgres'
          ? repository
          : new FakeRenewalNoticeDeliveryRepository(() => now, hasher);
      const id = await quarantinedDelivery('outcome_unknown', targetRepository);
      const inspected = await targetRepository.findById(id);
      if (!inspected) throw new Error('Expected the inspected notice');
      const competingInput = {
        id,
        expectedAttemptCount: inspected.attemptCount,
        reason: 'Another operator checked attempt 1',
        requeuedBy: 'other@example.com',
        requeuedAt: now,
        confirmedNoSend: true,
      };
      await targetRepository.requeue(competingInput);
      await targetRepository.claim({
        id,
        attemptId: 'attempt-2',
        startedAt: now,
      });
      const failure = {
        id,
        attemptId: 'attempt-2',
        failureClass:
          status === 'outcome_unknown'
            ? ('provider_outcome_unknown' as const)
            : ('provider_terminal_failure' as const),
        failureCode: 'provider_failure',
        failedAt: now,
      };
      if (status === 'outcome_unknown')
        await targetRepository.markOutcomeUnknown(failure);
      else await targetRepository.markTerminalFailure(failure);
      const before = await targetRepository.findById(id);
      expect(before).toMatchObject({
        attemptCount: 2,
        requeueAudit: [
          { priorAttemptCount: 1, requeuedBy: 'other@example.com' },
        ],
      });
      const staleInput = {
        deliveryId: id,
        expectedAttemptCount: inspected.attemptCount,
        reason: 'Only attempt 1 was checked',
        operator: OPERATOR,
        confirmedNoSend: true,
      };

      await expect(
        new RequeueRenewalNoticeDeliveryUseCase(
          targetRepository,
          () => now,
        ).execute(staleInput),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      if (backend === 'Postgres')
        await expect(
          runScript([
            '--delivery-id',
            id,
            '--expected-attempt-count',
            String(inspected.attemptCount),
            '--reason',
            'Only attempt 1 was checked',
            '--confirmed-no-send',
          ]),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(targetRepository.findById(id)).resolves.toEqual(before);
    },
  );

  it('requeues an unknown outcome with its audit, and the next run finds it due', async () => {
    const id = await quarantinedDelivery('outcome_unknown');

    await runScript([
      '--delivery-id',
      id,
      '--expected-attempt-count',
      '1',
      '--reason',
      'Resend shows no email for this notice',
      '--confirmed-no-send',
    ]);

    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'queued',
      failureClass: null,
      failureCode: null,
      requeueReason: 'Resend shows no email for this notice',
      requeuedBy: OPERATOR,
      requeuedAt: now,
      requeueAudit: [
        {
          reason: 'Resend shows no email for this notice',
          requeuedAt: now.toISOString(),
          requeuedBy: OPERATOR,
          confirmedNoSend: true,
          priorStatus: 'outcome_unknown',
          priorAttemptCount: 1,
        },
      ],
    });
    await expect(
      repository.findDue({ now, limit: Number.MAX_SAFE_INTEGER }),
    ).resolves.toContainEqual(expect.objectContaining({ id }));
  });

  it('sends a requeued notice through dispatch and records its delivery without losing the audit', async () => {
    const id = await quarantinedDelivery('outcome_unknown');
    const before = await repository.findById(id);
    await runScript([
      '--delivery-id',
      id,
      '--expected-attempt-count',
      '1',
      '--reason',
      'Provider confirmed no send',
      '--confirmed-no-send',
    ]);
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      results: [{ status: 'accepted', providerEventId: `email_${id}` }],
    });
    const dispatch = new DispatchRenewalNoticeDeliveryUseCase(
      repository,
      gateway,
      await createMatchingRenewalNoticeTargets({
        externalSubscriptionIds: [`sub_${id}`],
        renewalAt: new Date('2027-10-18T12:00:00.000Z'),
        destination: `subscriber-${id}@example.com`,
      }),
      hasher,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => now,
    );

    await dispatch.execute({ deliveryId: id });
    await repository.recordProviderOutcome({
      providerEventId: `email_${id}`,
      outcome: { kind: 'delivered' },
      observedAt: now,
    });

    expect(gateway.sendInputs).toHaveLength(1);
    expect(gateway.sendInputs[0]?.idempotencyKey).toBe(
      before?.providerIdempotencyKey,
    );
    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'delivered',
      payloadSnapshot: before?.payloadSnapshot,
      payloadHash: before?.payloadHash,
      requeueAudit: [
        expect.objectContaining({
          requeuedBy: OPERATOR,
          confirmedNoSend: true,
        }),
      ],
    });
  });

  // Two reports can return the notice to the status and attempt that were read,
  // now with an email ID. Clearing one unseen would lose it from the audit.
  it('rejects a stale requeue after reports store an email ID', {
    meta: {
      ruleProof: {
        file: 'tests/integration/requeue-renewal-notice.integration.test.ts',
        title: 'rejects a stale requeue after reports store an email ID',
      },
    },
  }, async () => {
    const id = await quarantinedDelivery('terminal_failure');
    const emailId = `email_${randomUUID()}`;
    const { read, resume } = pauseAfterNextRead();
    // Attach rejection handling before allowing either operation to finish.
    const result = runScript([
      '--delivery-id',
      id,
      '--expected-attempt-count',
      '1',
      '--reason',
      'Sender fixed',
    ]).then(
      () => ({ code: 'unexpected_success' }),
      (error: unknown) => error,
    );
    await read.promise;
    try {
      for (const outcome of [
        { kind: 'delivered' as const },
        {
          kind: 'failed' as const,
          failureClass: 'provider_bounced' as const,
          failureCode: 'Permanent',
        },
      ]) {
        await expect(
          repository.recordProviderOutcome({
            providerEventId: emailId,
            deliveryId: id,
            outcome,
            observedAt: now,
          }),
        ).resolves.toBe('recorded');
      }
    } finally {
      resume.resolve(undefined);
    }

    await expect(result).resolves.toMatchObject({ code: 'CONFLICT' });
    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'terminal_failure',
      failureClass: 'provider_bounced',
      attemptCount: 1,
      providerEventId: emailId,
      requeueAudit: [],
    });
  });

  it.each(['queued', 'outcome_unknown'] as const)(
    'rejects a stale requeue after another operator leaves the notice %s',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/requeue-renewal-notice.integration.test.ts',
          title:
            'rejects a stale requeue after another operator leaves the notice %s',
        },
      },
    },
    async (newStatus) => {
      const id = await quarantinedDelivery('outcome_unknown');
      const { read, resume } = pauseAfterNextRead();
      const staleAttempt = runScript([
        '--delivery-id',
        id,
        '--expected-attempt-count',
        '1',
        '--reason',
        'First attempt was not sent',
        '--confirmed-no-send',
      ]);
      // Attach rejection handling before allowing either operation to finish.
      const result = staleAttempt.then(
        () => ({ code: 'unexpected_success' }),
        (error: unknown) => error,
      );
      await read.promise;
      try {
        await repository.requeue({
          id,
          expectedAttemptCount: 1,
          reason: 'Other operator recovery',
          requeuedBy: 'other@example.com',
          requeuedAt: now,
          confirmedNoSend: true,
        });
        if (newStatus === 'outcome_unknown') {
          await repository.claim({
            id,
            attemptId: 'attempt-2',
            startedAt: now,
          });
          await repository.markOutcomeUnknown({
            id,
            attemptId: 'attempt-2',
            failureClass: 'provider_outcome_unknown',
            failureCode: 'provider_timeout',
            failedAt: now,
          });
        }
      } finally {
        resume.resolve(undefined);
      }

      await expect(result).resolves.toMatchObject({ code: 'CONFLICT' });
      await expect(repository.findById(id)).resolves.toMatchObject({
        status: newStatus,
        attemptCount: newStatus === 'outcome_unknown' ? 2 : 1,
        requeueAudit: [
          expect.objectContaining({
            reason: 'Other operator recovery',
            requeuedBy: 'other@example.com',
          }),
        ],
      });
    },
  );

  it('leaves an unknown outcome quarantined without the no-send confirmation', async () => {
    const id = await quarantinedDelivery('outcome_unknown');

    await expect(
      runScript([
        '--delivery-id',
        id,
        '--expected-attempt-count',
        '1',
        '--reason',
        'Retry requested',
      ]),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'outcome_unknown',
      failureCode: 'provider_timeout',
      requeuedBy: null,
      requeueAudit: [],
    });
  });

  it('requeues a terminal failure without a no-send confirmation, and records that', async () => {
    const id = await quarantinedDelivery('terminal_failure');

    await runScript([
      '--delivery-id',
      id,
      '--expected-attempt-count',
      '1',
      '--reason',
      'Subscriber fixed their mailbox; resend approved',
    ]);

    await expect(repository.findById(id)).resolves.toMatchObject({
      status: 'queued',
      requeueAudit: [
        expect.objectContaining({
          confirmedNoSend: false,
          priorStatus: 'terminal_failure',
        }),
      ],
    });
  });
});
