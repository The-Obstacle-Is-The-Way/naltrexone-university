import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import type { ClaimRenewalNoticeDeliveryInput } from '@/src/application/ports/repositories';
import type { TransactionalEmailSendResult } from '@/src/application/ports/transactional-email-gateway';
import {
  createTransactionalEmailPayloadSnapshot,
  getRenewalNoticeProviderIdempotencyKey,
} from '@/src/application/shared/transactional-email-payload';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakeRenewalNoticeDeliveryRepository,
  FakeSha256Hasher,
  FakeSubscriptionRepository,
  FakeTransactionalEmailGateway,
  FakeUserRepository,
} from '@/src/application/test-helpers/fakes';
import type { NewRenewalNoticeDelivery } from '@/src/domain/entities';
import { DispatchRenewalNoticeDeliveryUseCase } from './dispatch-renewal-notice-delivery';

const now = new Date('2026-08-06T18:00:00.000Z');
const deliveryId = '11111111-1111-4111-8111-111111111111';
const payload = {
  from: 'Addiction Boards <notices@addictionboards.com>',
  to: 'subscriber@example.com',
  replyTo: 'support@addictionboards.com',
  subject: 'Your renewal terms',
  html: '<p>Renewal terms</p>',
  text: 'Renewal terms',
};
const hasher = new FakeSha256Hasher();
// These cases dispatch acknowledgments, which are never revalidated.
const noticeTargets = {
  subscriptions: new FakeSubscriptionRepository(),
  users: new FakeUserRepository(),
};

function createDelivery(
  overrides: Partial<NewRenewalNoticeDelivery> = {},
): NewRenewalNoticeDelivery {
  const { snapshot, hash } = createTransactionalEmailPayloadSnapshot(
    payload,
    hasher,
  );
  return {
    id: deliveryId,
    noticeKind: 'acknowledgment',
    consentRecordId: '22222222-2222-4222-8222-222222222222',
    externalSubscriptionId: null,
    applicableAt: null,
    disclosureVersion: '2026-08-05',
    destination: payload.to,
    providerIdempotencyKey: getRenewalNoticeProviderIdempotencyKey(deliveryId),
    payloadSnapshot: snapshot,
    payloadHash: hash,
    ...overrides,
  };
}

function createUseCase(input: {
  repository: FakeRenewalNoticeDeliveryRepository;
  gateway: FakeTransactionalEmailGateway;
  currentTime?: () => Date;
  logger?: FakeLogger;
  alerts?: FakeOperationalAlerts;
}) {
  return new DispatchRenewalNoticeDeliveryUseCase(
    input.repository,
    input.gateway,
    noticeTargets,
    hasher,
    input.logger ?? new FakeLogger(),
    input.alerts ?? new FakeOperationalAlerts(),
    input.currentTime ?? (() => now),
    () => 'attempt-1',
  );
}

describe('DispatchRenewalNoticeDeliveryUseCase', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('leaves a queued row untouched when the gateway is unconfigured', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({ configured: false });
    const useCase = createUseCase({ repository, gateway });

    await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
      outcome: 'skipped_unconfigured',
      delivery: { status: 'queued', attemptCount: 0 },
    });
    expect(gateway.sendInputs).toEqual([]);
    expect(repository.records[0]).toMatchObject({
      status: 'queued',
      attemptCount: 0,
      attemptId: null,
    });
  });

  it.each([
    {
      label: 'provider idempotency key',
      corrupt: (delivery: NewRenewalNoticeDelivery) => ({
        ...delivery,
        providerIdempotencyKey: 'wrong-key',
      }),
      failureCode: 'provider_idempotency_key_mismatch',
    },
    {
      label: 'payload snapshot hash',
      corrupt: (delivery: NewRenewalNoticeDelivery) => ({
        ...delivery,
        payloadHash: '0'.repeat(64),
      }),
      failureCode: 'payload_snapshot_integrity_failure',
    },
  ])(
    'quarantines a corrupted $label without calling the provider',
    async ({ corrupt, failureCode }) => {
      const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
      const saved = await repository.saveQueued(createDelivery());
      repository.records[0] = {
        ...saved,
        ...corrupt(saved),
      };
      const gateway = new FakeTransactionalEmailGateway({ configured: true });
      const useCase = createUseCase({ repository, gateway });

      await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
        outcome: 'attempted',
        delivery: {
          status: 'terminal_failure',
          attemptCount: 1,
          failureClass: 'payload_integrity_failure',
          failureCode,
        },
      });
      expect(gateway.sendInputs).toEqual([]);
    },
  );

  it('persists the claim before the provider call and records delivery', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    let stateObservedDuringSend: unknown;
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      results: [{ status: 'accepted', providerEventId: 'email_123' }],
      onSend: () => {
        stateObservedDuringSend = structuredClone(repository.records[0]);
      },
    });
    const useCase = createUseCase({ repository, gateway });

    await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
      outcome: 'attempted',
      delivery: {
        status: 'accepted',
        providerEventId: 'email_123',
        attemptCount: 1,
        attemptId: 'attempt-1',
        attemptStartedAt: now,
      },
    });
    expect(stateObservedDuringSend).toMatchObject({
      status: 'processing',
      attemptCount: 1,
      attemptId: 'attempt-1',
      attemptStartedAt: now,
    });
    expect(gateway.sendInputs).toEqual([
      {
        deliveryId,
        idempotencyKey: getRenewalNoticeProviderIdempotencyKey(deliveryId),
        payload,
      },
    ]);
  });

  describe('when an operator requeues a notice whose email failed', () => {
    async function requeuedAfterBounce(
      ...laterResults: TransactionalEmailSendResult[]
    ) {
      const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
      await repository.saveQueued(createDelivery());
      const gateway = new FakeTransactionalEmailGateway({
        configured: true,
        results: [
          { status: 'accepted', providerEventId: 'email_123' },
          ...laterResults,
        ],
      });
      const logger = new FakeLogger();
      const alerts = new FakeOperationalAlerts();
      const useCase = createUseCase({ repository, gateway, logger, alerts });
      await useCase.execute({ deliveryId });
      await repository.recordProviderOutcome({
        providerEventId: 'email_123',
        outcome: {
          kind: 'failed',
          failureClass: 'provider_bounced',
          failureCode: 'Permanent',
        },
        observedAt: now,
      });
      await repository.requeue({
        id: deliveryId,
        expectedAttemptCount: 1,
        reason: 'Mailbox fixed',
        requeuedBy: 'operator@example.com',
        requeuedAt: now,
        confirmedNoSend: false,
      });
      return { repository, logger, alerts, useCase };
    }

    it('accepts the new email the provider sends', async () => {
      const { alerts, useCase } = await requeuedAfterBounce({
        status: 'accepted',
        providerEventId: 'email_456',
      });

      await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
        outcome: 'attempted',
        delivery: { status: 'accepted', providerEventId: 'email_456' },
      });
      expect(alerts.raised).toEqual([]);
    });

    // Resend answers a key it has seen within 24 hours with the earlier email
    // and sends nothing, so the notice still has not arrived.
    it('fails and alerts when the provider returns the failed email again', async () => {
      const { logger, alerts, useCase } = await requeuedAfterBounce({
        status: 'accepted',
        providerEventId: 'email_123',
      });

      await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
        outcome: 'attempted',
        delivery: {
          status: 'terminal_failure',
          failureClass: 'provider_terminal_failure',
          failureCode: 'idempotent_replay_of_failed_send',
          providerEventId: null,
        },
      });
      expect(logger.errorCalls).toEqual([
        {
          context: {
            deliveryId,
            failureClass: 'provider_terminal_failure',
            failureCode: 'idempotent_replay_of_failed_send',
          },
          msg: 'Renewal notice delivery requires operator recovery',
        },
      ]);
      expect(alerts.raised).toEqual([
        { kind: 'renewal_notice_terminal_failure', count: 1 },
      ]);
    });

    // The second requeue's own audit entry has no email ID, because the
    // returned email was not stored. The first entry still names it.
    it('fails again when a second requeue gets the same failed email back', async () => {
      const { repository, alerts, useCase } = await requeuedAfterBounce(
        { status: 'accepted', providerEventId: 'email_123' },
        { status: 'accepted', providerEventId: 'email_123' },
      );
      await useCase.execute({ deliveryId });
      await repository.requeue({
        id: deliveryId,
        expectedAttemptCount: 2,
        reason: 'Retried too soon',
        requeuedBy: 'operator@example.com',
        requeuedAt: now,
        confirmedNoSend: false,
      });

      await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
        delivery: {
          status: 'terminal_failure',
          failureCode: 'idempotent_replay_of_failed_send',
        },
      });
      expect(alerts.raised).toHaveLength(2);
    });

    // A refusal carries no email ID, and neither does an audit entry written
    // before requeues kept one. The two must not read as the same email.
    it('still retries after a rate limit when the audit entry predates email IDs', async () => {
      const { repository, useCase } = await requeuedAfterBounce({
        status: 'transient_failure',
        failureCode: 'rate_limit_exceeded',
      });
      const [record] = repository.records;
      if (!record) throw new Error('Expected a delivery fixture');
      record.requeueAudit = record.requeueAudit.map(
        ({ priorProviderEventId: _dropped, ...entry }) => entry,
      );

      await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
        delivery: { status: 'transient_failure' },
      });
    });
  });

  // DEBT-414 F21: the provider can report on an email before the send that
  // made it has returned. The report is the stronger evidence, so it stands,
  // and dispatch raises no alert of its own about a settled notice.
  describe('when the report on a send arrives before its response', () => {
    const endings = [
      {
        ending: 'accepts the send',
        respond: () => {},
        results: [
          { status: 'accepted' as const, providerEventId: 'email_123' },
        ],
      },
      {
        ending: 'answers ambiguously',
        respond: () => {},
        results: [
          { status: 'outcome_unknown' as const, failureCode: 'ETIMEDOUT' },
        ],
      },
      {
        ending: 'throws',
        respond: () => {
          throw new Error('connection reset');
        },
        results: [],
      },
      {
        ending: 'refuses a repeat of the request',
        respond: () => {},
        results: [
          {
            status: 'terminal_failure' as const,
            failureCode: 'invalid_idempotent_request',
          },
        ],
      },
    ];
    const reports = [
      {
        report: 'delivery',
        outcome: { kind: 'delivered' as const },
        recorded: { status: 'delivered', failureClass: null },
      },
      {
        report: 'bounce',
        outcome: {
          kind: 'failed' as const,
          failureClass: 'provider_bounced' as const,
          failureCode: 'Permanent',
        },
        recorded: {
          status: 'terminal_failure',
          failureClass: 'provider_bounced',
        },
      },
    ] as const;

    it.each(
      reports.flatMap((report) =>
        endings.map((ending) => ({ ...report, ...ending })),
      ),
    )(
      'keeps the $report report when the provider then $ending',
      {
        meta: {
          ruleProof: {
            file: 'src/application/use-cases/dispatch-renewal-notice-delivery.test.ts',
            title: 'keeps the $report report when the provider then $ending',
          },
        },
      },
      async ({ outcome, recorded, respond, results }) => {
        const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
        await repository.saveQueued(createDelivery());
        const gateway = new FakeTransactionalEmailGateway({
          configured: true,
          results,
          onSend: async (input) => {
            await repository.recordProviderOutcome({
              providerEventId: 'email_123',
              deliveryId: input.deliveryId,
              outcome,
              observedAt: now,
            });
            respond();
          },
        });
        const logger = new FakeLogger();
        const alerts = new FakeOperationalAlerts();

        await expect(
          createUseCase({ repository, gateway, logger, alerts }).execute({
            deliveryId,
          }),
        ).resolves.toMatchObject({
          outcome: 'attempted',
          delivery: { ...recorded, providerEventId: 'email_123' },
        });

        expect(repository.records[0]).toMatchObject(recorded);
        expect(alerts.raised).toEqual([]);
        expect(logger.errorCalls).toEqual([]);
      },
    );

    // A report on an earlier email whose ID was never stored: the new email's
    // ID is then not stored, so no report on it can settle the notice.
    it.each([
      {
        action: 'alerts with both email IDs when an earlier email bounced',
        outcome: reports[1].outcome,
        status: 'terminal_failure',
        errorCalls: [
          {
            context: {
              deliveryId,
              providerEventId: 'email_earlier',
              acceptedProviderEventId: 'email_new',
            },
            msg: 'Renewal notice failed on another email than the one accepted',
          },
        ],
        raised: [{ kind: 'renewal_notice_terminal_failure', count: 1 }],
      },
      {
        action: 'stays quiet when an earlier email arrived',
        outcome: reports[0].outcome,
        status: 'delivered',
        errorCalls: [],
        raised: [],
      },
    ])(
      '$action while the new one is accepted',
      {
        meta: {
          ruleProof: {
            file: 'src/application/use-cases/dispatch-renewal-notice-delivery.test.ts',
            title: '$action while the new one is accepted',
          },
        },
      },
      async ({ outcome, status, errorCalls, raised }) => {
        const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
        await repository.saveQueued(createDelivery());
        const gateway = new FakeTransactionalEmailGateway({
          configured: true,
          results: [{ status: 'accepted', providerEventId: 'email_new' }],
          onSend: async (input) => {
            await repository.recordProviderOutcome({
              providerEventId: 'email_earlier',
              deliveryId: input.deliveryId,
              outcome,
              observedAt: now,
            });
          },
        });
        const logger = new FakeLogger();
        const alerts = new FakeOperationalAlerts();

        await expect(
          createUseCase({ repository, gateway, logger, alerts }).execute({
            deliveryId,
          }),
        ).resolves.toMatchObject({
          delivery: { status, providerEventId: 'email_earlier' },
        });

        expect(logger.errorCalls).toEqual(errorCalls);
        expect(alerts.raised).toEqual(raised);
      },
    );
  });

  it.each([
    {
      result: {
        status: 'transient_failure' as const,
        failureCode: 'rate_limit_exceeded',
      },
      expectedStatus: 'transient_failure',
      expectedFailureClass: 'provider_non_acceptance',
      expectedNextAttemptAt: '2026-08-06T18:15:00.000Z',
    },
    {
      result: {
        status: 'terminal_failure' as const,
        failureCode: 'invalid_idempotent_request',
      },
      expectedStatus: 'terminal_failure',
      expectedFailureClass: 'provider_terminal_failure',
      expectedNextAttemptAt: null,
    },
    {
      result: {
        status: 'outcome_unknown' as const,
        failureCode: 'ETIMEDOUT',
      },
      expectedStatus: 'outcome_unknown',
      expectedFailureClass: 'provider_outcome_unknown',
      expectedNextAttemptAt: null,
    },
  ])(
    'persists $expectedStatus and returns successfully',
    async ({
      result: gatewayResult,
      expectedStatus,
      expectedFailureClass,
      expectedNextAttemptAt,
    }) => {
      const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
      await repository.saveQueued(createDelivery());
      const gateway = new FakeTransactionalEmailGateway({
        configured: true,
        results: [gatewayResult],
      });
      const useCase = createUseCase({ repository, gateway });

      const result = await useCase.execute({ deliveryId });

      expect(result).toMatchObject({
        outcome: 'attempted',
        delivery: {
          status: expectedStatus,
          failureClass: expectedFailureClass,
          failureCode: gatewayResult.failureCode,
        },
      });
      expect(result.delivery?.nextAttemptAt?.toISOString() ?? null).toBe(
        expectedNextAttemptAt,
      );
    },
  );

  it('uses one provider call when two workers dispatch the same row', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      results: [{ status: 'accepted', providerEventId: 'email_123' }],
    });
    const useCase = createUseCase({ repository, gateway });

    const results = await Promise.all([
      useCase.execute({ deliveryId }),
      useCase.execute({ deliveryId }),
    ]);

    expect(gateway.sendInputs).toHaveLength(1);
    expect(
      results.filter(
        (result) =>
          result.outcome === 'attempted' &&
          result.delivery.status === 'accepted',
      ),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.outcome === 'claim_lost'),
    ).toHaveLength(1);
  });

  it('reuses the stable key and immutable payload after a due transient failure', async () => {
    let currentTime = now;
    let attempt = 0;
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      results: [
        { status: 'transient_failure', failureCode: 'rate_limit_exceeded' },
        { status: 'accepted', providerEventId: 'email_123' },
      ],
    });
    const useCase = new DispatchRenewalNoticeDeliveryUseCase(
      repository,
      gateway,
      noticeTargets,
      hasher,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => currentTime,
      () => `attempt-${++attempt}`,
    );

    await useCase.execute({ deliveryId });
    currentTime = new Date('2026-08-06T18:15:00.000Z');
    await useCase.execute({ deliveryId });

    expect(gateway.sendInputs).toHaveLength(2);
    expect(gateway.sendInputs[1]).toEqual(gateway.sendInputs[0]);
    expect(repository.records[0]).toMatchObject({
      status: 'accepted',
      attemptCount: 2,
    });
  });

  it('returns not found before attempting a provider call', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    const gateway = new FakeTransactionalEmailGateway({ configured: true });
    const useCase = createUseCase({ repository, gateway });

    await expect(useCase.execute({ deliveryId })).rejects.toEqual(
      new ApplicationError('NOT_FOUND', 'Renewal notice delivery not found'),
    );
    expect(gateway.sendInputs).toEqual([]);
  });

  it('quarantines an unexpected gateway exception as outcome unknown', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      onSend: () => {
        throw new Error('unexpected adapter failure');
      },
    });
    const useCase = createUseCase({ repository, gateway });

    await expect(useCase.execute({ deliveryId })).resolves.toMatchObject({
      outcome: 'attempted',
      delivery: {
        status: 'outcome_unknown',
        failureCode: 'unexpected_gateway_exception',
      },
    });
  });

  it('signals an outcome-unknown failure code without logging the recipient', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      results: [
        { status: 'outcome_unknown', failureCode: 'future_provider_error' },
      ],
    });
    const logger = new FakeLogger();
    const alerts = new FakeOperationalAlerts();
    const useCase = createUseCase({ repository, gateway, logger, alerts });

    await useCase.execute({ deliveryId });

    expect(logger.errorCalls).toEqual([
      {
        context: {
          deliveryId,
          failureCode: 'future_provider_error',
        },
        msg: 'Renewal notice delivery outcome is unknown',
      },
    ]);
    expect(alerts.raised).toEqual([
      { kind: 'renewal_notice_outcome_unknown', count: 1 },
    ]);
    expect(JSON.stringify(logger.errorCalls)).not.toContain(payload.to);
  });

  it('alerts on a provider terminal refusal before an acknowledgment can be forgotten', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({
      configured: true,
      results: [{ status: 'terminal_failure', failureCode: 'invalid_api_key' }],
    });
    const logger = new FakeLogger();
    const alerts = new FakeOperationalAlerts();

    await createUseCase({ repository, gateway, logger, alerts }).execute({
      deliveryId,
    });

    expect(repository.records[0]?.status).toBe('terminal_failure');
    expect(alerts.raised).toEqual([
      { kind: 'renewal_notice_terminal_failure', count: 1 },
    ]);
    expect(JSON.stringify(logger.errorCalls)).not.toContain(payload.to);
  });

  it('alerts on corrupt payload evidence even when diagnostic logging fails', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    const saved = await repository.saveQueued(createDelivery());
    repository.records[0] = { ...saved, payloadHash: '0'.repeat(64) };
    const gateway = new FakeTransactionalEmailGateway({ configured: true });
    const logger = new FakeLogger();
    vi.spyOn(logger, 'error').mockImplementation(() => {
      throw new Error('log unavailable');
    });
    const alerts = new FakeOperationalAlerts();

    await createUseCase({ repository, gateway, logger, alerts }).execute({
      deliveryId,
    });

    expect(alerts.raised).toEqual([
      { kind: 'renewal_notice_terminal_failure', count: 1 },
    ]);
    expect(gateway.sendInputs).toEqual([]);
  });

  it('reads the system clock and makes its own attempt ids when none are injected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const useCase = new DispatchRenewalNoticeDeliveryUseCase(
      repository,
      new FakeTransactionalEmailGateway({ configured: true }),
      noticeTargets,
      hasher,
      new FakeLogger(),
      new FakeOperationalAlerts(),
    );

    const result = await useCase.execute({ deliveryId });

    expect(result.delivery).toMatchObject({
      status: 'accepted',
      attemptStartedAt: now,
      attemptId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    });
  });

  // Only a payload that fails its integrity checks ends the notice; any
  // other failure is a fault to surface, not a fact about the notice.
  it('rethrows an unexpected failure while checking the payload', async () => {
    class UnavailableHasher extends FakeSha256Hasher {
      override hash(): string {
        throw new Error('hasher unavailable');
      }
    }
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const useCase = new DispatchRenewalNoticeDeliveryUseCase(
      repository,
      new FakeTransactionalEmailGateway({ configured: true }),
      noticeTargets,
      new UnavailableHasher(),
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => now,
      () => 'attempt-1',
    );

    await expect(useCase.execute({ deliveryId })).rejects.toThrow(
      'hasher unavailable',
    );
    expect(repository.records[0]?.status).toBe('queued');
  });

  it('reports a lost claim when another worker holds a notice it would refuse', async () => {
    const repository = new FakeRenewalNoticeDeliveryRepository(() => now);
    await repository.saveQueued(createDelivery());
    const claimed = await repository.claim({
      id: deliveryId,
      attemptId: 'other-worker',
      startedAt: now,
    });
    if (!claimed) throw new Error('Expected the other worker to claim it');
    repository.records[0] = { ...claimed, payloadHash: '0'.repeat(64) };
    const gateway = new FakeTransactionalEmailGateway({ configured: true });

    await expect(
      createUseCase({ repository, gateway }).execute({ deliveryId }),
    ).resolves.toEqual({ outcome: 'claim_lost', delivery: null });
    expect(repository.records[0]?.attemptId).toBe('other-worker');
  });

  // The repository returns the claim with the attempt id it was given; a
  // claim without one breaks that contract, and the use case refuses it.
  it('fails loudly when a claim comes back without its attempt id', async () => {
    class AttemptlessClaims extends FakeRenewalNoticeDeliveryRepository {
      override async claim(input: ClaimRenewalNoticeDeliveryInput) {
        const claimed = await super.claim(input);
        return claimed && { ...claimed, attemptId: null };
      }
    }
    const repository = new AttemptlessClaims(() => now);
    await repository.saveQueued(createDelivery());
    const gateway = new FakeTransactionalEmailGateway({ configured: true });

    await expect(
      createUseCase({ repository, gateway }).execute({ deliveryId }),
    ).rejects.toEqual(
      new ApplicationError(
        'INTERNAL_ERROR',
        'Claimed renewal notice delivery is missing its attempt ID',
      ),
    );
  });
});
