import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  RenewalNoticeDeliveryRepository,
  RenewalNoticeProviderOutcome,
} from '@/src/application/ports/repositories';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import {
  createTransactionalEmailPayloadSnapshot,
  getRenewalNoticeProviderIdempotencyKey,
} from '@/src/application/shared/transactional-email-payload';
import type { RenewalNoticeDelivery } from '@/src/domain/entities';

export type RenewalNoticeProviderReportHarness = {
  repository: RenewalNoticeDeliveryRepository;
  hasher: Sha256Hasher;
};

const claimedAt = new Date('2026-12-22T09:00:00.000Z');
const reportedAt = new Date('2026-12-22T09:00:01.000Z');
const finishedAt = new Date('2026-12-22T09:00:02.000Z');
const requeuedAt = new Date('2026-12-23T12:00:00.000Z');
const quarantinedAt = new Date('2026-12-24T09:00:00.000Z');
const acceptedAt = new Date('2026-12-24T09:00:01.000Z');

const delivered: RenewalNoticeProviderOutcome = { kind: 'delivered' };
const bounced: RenewalNoticeProviderOutcome = {
  kind: 'failed',
  failureClass: 'provider_bounced',
  failureCode: 'Permanent',
};
const outcomes = [
  {
    report: 'delivery',
    outcome: delivered,
    recorded: { status: 'delivered', failureClass: null, failureCode: null },
  },
  {
    report: 'bounce',
    outcome: bounced,
    recorded: {
      status: 'terminal_failure',
      failureClass: 'provider_bounced',
      failureCode: 'Permanent',
    },
  },
] as const;

/** Queues a notice and returns its ID. */
export async function queueReminder({
  repository,
  hasher,
}: RenewalNoticeProviderReportHarness): Promise<string> {
  const id = randomUUID();
  const destination = `subscriber-${id}@example.com`;
  const { snapshot, hash } = createTransactionalEmailPayloadSnapshot(
    {
      from: 'Addiction Boards <notices@addictionboards.com>',
      to: destination,
      replyTo: 'support@addictionboards.com',
      subject: 'Annual subscription reminder',
      html: '<p>Annual subscription reminder</p>',
      text: 'Annual subscription reminder',
    },
    hasher,
  );
  await repository.saveQueued({
    id,
    noticeKind: 'annual_reminder',
    consentRecordId: null,
    externalSubscriptionId: `sub_${id}`,
    applicableAt: new Date('2027-01-28T12:00:00.000Z'),
    disclosureVersion: '2026-08-05',
    destination,
    providerIdempotencyKey: getRenewalNoticeProviderIdempotencyKey(id),
    payloadSnapshot: snapshot,
    payloadHash: hash,
  });
  return id;
}

/**
 * DEBT-414 F21: a provider's report can reach us before the send that caused
 * it has returned the email's ID. The same scenarios run against the fake and
 * the Postgres adapter, so dispatch's unit tests cannot pass on a store that
 * matches reports differently from production's.
 */
export function runRenewalNoticeProviderReportContract(
  adapter: string,
  createHarness: () => Promise<RenewalNoticeProviderReportHarness>,
): void {
  const newEmailId = () => `email_${randomUUID()}`;

  async function noticeInFlight() {
    const harness = await createHarness();
    const id = await queueReminder(harness);
    await harness.repository.claim({
      id,
      attemptId: 'attempt-1',
      startedAt: claimedAt,
    });
    return { repository: harness.repository, id };
  }

  async function read(
    repository: RenewalNoticeDeliveryRepository,
    id: string,
  ): Promise<RenewalNoticeDelivery> {
    const delivery = await repository.findById(id);
    if (!delivery) throw new Error('Expected the notice to exist');
    return delivery;
  }

  // Every way dispatch can end an attempt, given the email ID the provider
  // returned if it accepted the send.
  const failure = {
    attemptId: 'attempt-1',
    failureCode: 'code',
    failedAt: finishedAt,
  };
  const attemptEndings = [
    {
      ending: 'an accepted send',
      finish: (
        repository: RenewalNoticeDeliveryRepository,
        id: string,
        emailId: string,
      ) =>
        repository.markAccepted({
          id,
          attemptId: 'attempt-1',
          providerEventId: emailId,
          completedAt: finishedAt,
        }),
    },
    {
      ending: 'a lost response',
      finish: (repository: RenewalNoticeDeliveryRepository, id: string) =>
        repository.markOutcomeUnknown({
          ...failure,
          id,
          failureClass: 'provider_outcome_unknown',
        }),
    },
    {
      ending: 'a refused repeat of the request',
      finish: (repository: RenewalNoticeDeliveryRepository, id: string) =>
        repository.markTerminalFailure({
          ...failure,
          id,
          failureClass: 'provider_terminal_failure',
        }),
    },
    {
      ending: 'a rate limit',
      finish: (repository: RenewalNoticeDeliveryRepository, id: string) =>
        repository.markTransientFailure({
          ...failure,
          id,
          failureClass: 'provider_non_acceptance',
          nextAttemptAt: requeuedAt,
        }),
    },
  ];

  // A notice whose first send was accepted as `firstEmailId` and bounced, and
  // which an operator then requeued.
  async function requeuedNotice() {
    const { repository, id } = await noticeInFlight();
    const firstEmailId = newEmailId();
    await repository.markAccepted({
      id,
      attemptId: 'attempt-1',
      providerEventId: firstEmailId,
      completedAt: finishedAt,
    });
    await repository.recordProviderOutcome({
      providerEventId: firstEmailId,
      deliveryId: id,
      outcome: bounced,
      observedAt: finishedAt,
    });
    await repository.requeue({
      id,
      expectedAttemptCount: 1,
      reason: 'Mailbox fixed',
      requeuedBy: 'operator@example.com',
      requeuedAt,
      confirmedNoSend: false,
    });
    const claimAgain = () =>
      repository.claim({ id, attemptId: 'attempt-2', startedAt: requeuedAt });
    return { repository, id, firstEmailId, claimAgain };
  }

  describe(`${adapter} renewal notice provider report contract`, () => {
    describe.each(outcomes)(
      'an early $report report',
      ({ outcome, recorded }) => {
        it('is matched by its tag and stores the email ID', async () => {
          const { repository, id } = await noticeInFlight();
          const emailId = newEmailId();

          await expect(
            repository.recordProviderOutcome({
              providerEventId: emailId,
              deliveryId: id,
              outcome,
              observedAt: reportedAt,
            }),
          ).resolves.toBe('recorded');

          await expect(read(repository, id)).resolves.toMatchObject({
            ...recorded,
            providerEventId: emailId,
            nextAttemptAt: null,
            updatedAt: reportedAt,
          });
        });

        it.each(attemptEndings)(
          'stands when $ending follows, which returns the notice as reported',
          async ({ finish }) => {
            const { repository, id } = await noticeInFlight();
            const emailId = newEmailId();
            await repository.recordProviderOutcome({
              providerEventId: emailId,
              deliveryId: id,
              outcome,
              observedAt: reportedAt,
            });
            const reported = await read(repository, id);

            await expect(finish(repository, id, emailId)).resolves.toEqual(
              reported,
            );
            await expect(read(repository, id)).resolves.toEqual(reported);
          },
        );

        it('stands through the stale-claim quarantine', async () => {
          const { repository, id } = await noticeInFlight();
          await repository.recordProviderOutcome({
            providerEventId: newEmailId(),
            deliveryId: id,
            outcome,
            observedAt: reportedAt,
          });
          const reported = await read(repository, id);

          await repository.markStaleProcessingUnknown({
            staleBefore: quarantinedAt,
            observedAt: quarantinedAt,
            limit: 100,
          });

          await expect(read(repository, id)).resolves.toEqual(reported);
        });
      },
    );

    it.each(outcomes)(
      'settles a quarantined send whose $report report arrives later',
      {
        meta: {
          ruleProof: {
            file: 'tests/shared/renewal-notice-provider-report-contract.ts',
            title:
              'settles a quarantined send whose $report report arrives later',
          },
        },
      },
      async ({ outcome, recorded }) => {
        const { repository, id } = await noticeInFlight();
        const emailId = newEmailId();
        await repository.markOutcomeUnknown({
          ...failure,
          id,
          failureClass: 'provider_outcome_unknown',
        });

        await expect(
          repository.recordProviderOutcome({
            providerEventId: emailId,
            deliveryId: id,
            outcome,
            observedAt: quarantinedAt,
          }),
        ).resolves.toBe('recorded');

        await expect(read(repository, id)).resolves.toMatchObject({
          ...recorded,
          providerEventId: emailId,
          updatedAt: quarantinedAt,
        });
      },
    );

    it('changes nothing when an early report is repeated, and takes a later bounce by email ID', async () => {
      const { repository, id } = await noticeInFlight();
      const emailId = newEmailId();
      const early = {
        providerEventId: emailId,
        deliveryId: id,
        outcome: delivered,
        observedAt: reportedAt,
      };
      await repository.recordProviderOutcome(early);
      const reported = await read(repository, id);

      await expect(repository.recordProviderOutcome(early)).resolves.toBe(
        'unchanged',
      );
      await expect(read(repository, id)).resolves.toEqual(reported);

      await expect(
        repository.recordProviderOutcome({
          providerEventId: emailId,
          outcome: bounced,
          observedAt: finishedAt,
        }),
      ).resolves.toBe('recorded');
      await expect(read(repository, id)).resolves.toMatchObject({
        status: 'terminal_failure',
        failureClass: 'provider_bounced',
      });
    });

    // The tag names the notice, not the send, so it also matches a report on
    // a send that a requeue replaced. The requeue's audit tells them apart.
    describe('a late report on a send that a requeue replaced', () => {
      it('has its email ID kept in the requeue audit', async () => {
        const { repository, id, firstEmailId } = await requeuedNotice();

        await expect(read(repository, id)).resolves.toMatchObject({
          providerEventId: null,
          requeueAudit: [{ priorProviderEventId: firstEmailId }],
        });
      });

      it.each([
        { state: 'queued again', reach: async () => {} },
        {
          state: 'in flight again',
          reach: async (notice: Awaited<ReturnType<typeof requeuedNotice>>) => {
            await notice.claimAgain();
          },
        },
        {
          state: 'quarantined after a second, lost send',
          reach: async (notice: Awaited<ReturnType<typeof requeuedNotice>>) => {
            await notice.claimAgain();
            await notice.repository.markOutcomeUnknown({
              ...failure,
              id: notice.id,
              attemptId: 'attempt-2',
              failureClass: 'provider_outcome_unknown',
            });
          },
        },
        {
          state: 'accepted as a new email',
          reach: async (notice: Awaited<ReturnType<typeof requeuedNotice>>) => {
            await notice.claimAgain();
            await notice.repository.markAccepted({
              id: notice.id,
              attemptId: 'attempt-2',
              providerEventId: newEmailId(),
              completedAt: requeuedAt,
            });
          },
        },
      ])(
        'changes nothing while the notice is $state',
        {
          meta: {
            ruleProof: {
              file: 'tests/shared/renewal-notice-provider-report-contract.ts',
              title: 'changes nothing while the notice is $state',
            },
          },
        },
        async ({ reach }) => {
          const notice = await requeuedNotice();
          const { repository, id, firstEmailId } = notice;
          await reach(notice);
          const before = await read(repository, id);

          for (const { outcome } of outcomes) {
            await expect(
              repository.recordProviderOutcome({
                providerEventId: firstEmailId,
                deliveryId: id,
                outcome,
                observedAt: quarantinedAt,
              }),
            ).resolves.toBe('unchanged');
          }

          await expect(read(repository, id)).resolves.toEqual(before);
        },
      );

      it('changes nothing after a second requeue, whose own send stored no email ID', async () => {
        const { repository, id, firstEmailId, claimAgain } =
          await requeuedNotice();
        await claimAgain();
        await repository.markTerminalFailure({
          ...failure,
          id,
          attemptId: 'attempt-2',
          failureClass: 'provider_terminal_failure',
        });
        await repository.requeue({
          id,
          expectedAttemptCount: 2,
          reason: 'Sender fixed',
          requeuedBy: 'operator@example.com',
          requeuedAt: quarantinedAt,
          confirmedNoSend: false,
        });
        const before = await read(repository, id);

        for (const { outcome } of outcomes) {
          await expect(
            repository.recordProviderOutcome({
              providerEventId: firstEmailId,
              deliveryId: id,
              outcome,
              observedAt: quarantinedAt,
            }),
          ).resolves.toBe('unchanged');
        }

        await expect(read(repository, id)).resolves.toEqual(before);
      });

      it.each(outcomes)(
        "does not stop the new send's own early $report report",
        async ({ outcome, recorded }) => {
          const { repository, id, claimAgain } = await requeuedNotice();
          await claimAgain();
          const secondEmailId = newEmailId();

          await expect(
            repository.recordProviderOutcome({
              providerEventId: secondEmailId,
              deliveryId: id,
              outcome,
              observedAt: requeuedAt,
            }),
          ).resolves.toBe('recorded');

          await expect(read(repository, id)).resolves.toMatchObject({
            ...recorded,
            providerEventId: secondEmailId,
            attemptId: 'attempt-2',
          });
        },
      );
    });

    // An operator can requeue a notice after wrongly confirming that a lost
    // send never happened. Its email ID was never stored, so no audit lists it.
    describe('a report on a lost send that an operator requeued', () => {
      async function wronglyRequeued() {
        const { repository, id } = await noticeInFlight();
        const lostEmailId = newEmailId();
        await repository.markOutcomeUnknown({
          ...failure,
          id,
          failureClass: 'provider_outcome_unknown',
        });
        await repository.requeue({
          id,
          expectedAttemptCount: 1,
          reason: 'No email in the dashboard',
          requeuedBy: 'operator@example.com',
          requeuedAt,
          confirmedNoSend: true,
        });
        const claimAgain = () =>
          repository.claim({
            id,
            attemptId: 'attempt-2',
            startedAt: quarantinedAt,
          });
        const report = (
          outcome: RenewalNoticeProviderOutcome,
          providerEventId = lostEmailId,
        ) =>
          repository.recordProviderOutcome({
            providerEventId,
            deliveryId: id,
            outcome,
            observedAt: quarantinedAt,
          });
        const newEmail = newEmailId();
        const acceptNewEmail = () =>
          repository.markAccepted({
            id,
            attemptId: 'attempt-2',
            providerEventId: newEmail,
            completedAt: acceptedAt,
          });
        return {
          repository,
          id,
          lostEmailId,
          newEmail,
          claimAgain,
          report,
          acceptNewEmail,
        };
      }

      it.each(outcomes)(
        'settles the queued notice on a $report report, so it is not sent again',
        async ({ outcome, recorded }) => {
          const { repository, id, claimAgain, report } =
            await wronglyRequeued();

          await expect(report(outcome)).resolves.toBe('recorded');

          await expect(claimAgain()).resolves.toBeNull();
          await expect(read(repository, id)).resolves.toMatchObject(recorded);
        },
      );

      // The lost email's bounce says nothing about the new one. If it kept the
      // notice, the new email's own reports would match nothing.
      it('gives way to the new email when a bounce lands before that is accepted', {
        meta: {
          ruleProof: {
            file: 'tests/shared/renewal-notice-provider-report-contract.ts',
            title:
              'gives way to the new email when a bounce lands before that is accepted',
          },
        },
      }, async () => {
        const { repository, id, newEmail, claimAgain, report, acceptNewEmail } =
          await wronglyRequeued();
        await claimAgain();
        await expect(report(bounced)).resolves.toBe('recorded');

        const accepted = await acceptNewEmail();

        expect(accepted).toMatchObject({
          status: 'accepted',
          providerEventId: newEmail,
          failureClass: null,
          failureCode: null,
          updatedAt: acceptedAt,
        });
        await expect(read(repository, id)).resolves.toEqual(accepted);

        await expect(report(bounced)).resolves.toBe('unchanged');
        await expect(read(repository, id)).resolves.toEqual(accepted);

        await expect(report(delivered, newEmail)).resolves.toBe('recorded');
        await expect(read(repository, id)).resolves.toMatchObject({
          status: 'delivered',
          providerEventId: newEmail,
        });
      });

      it('stands when it is a delivery, because the notice has arrived', async () => {
        const { repository, id, lostEmailId, claimAgain, report, ...notice } =
          await wronglyRequeued();
        await claimAgain();
        await expect(report(delivered)).resolves.toBe('recorded');
        const reported = await read(repository, id);
        expect(reported).toMatchObject({
          status: 'delivered',
          providerEventId: lostEmailId,
        });

        await expect(notice.acceptNewEmail()).resolves.toEqual(reported);
        await expect(read(repository, id)).resolves.toEqual(reported);
      });

      // The provider refused the latest request, so that attempt sent nothing.
      // A delivery is still true of the notice. A failure says no more than
      // the refusal does, and must not stop a retry already scheduled.
      it.each([
        {
          state: 'waiting to retry a refused request',
          refuse: (repository: RenewalNoticeDeliveryRepository, id: string) =>
            repository.markTransientFailure({
              ...failure,
              id,
              attemptId: 'attempt-2',
              failureClass: 'provider_non_acceptance',
              nextAttemptAt: quarantinedAt,
            }),
        },
        {
          state: 'stopped by a refused request',
          refuse: (repository: RenewalNoticeDeliveryRepository, id: string) =>
            repository.markTerminalFailure({
              ...failure,
              id,
              attemptId: 'attempt-2',
              failureClass: 'provider_terminal_failure',
            }),
        },
      ])(
        'takes a delivery but not a failure for a notice $state',
        async ({ refuse }) => {
          const { repository, id, claimAgain, report } =
            await wronglyRequeued();
          await claimAgain();
          await refuse(repository, id);
          const refused = await read(repository, id);

          await expect(report(bounced)).resolves.toBe('unchanged');
          await expect(read(repository, id)).resolves.toEqual(refused);

          await expect(report(delivered)).resolves.toBe('recorded');
          await expect(read(repository, id)).resolves.toMatchObject({
            status: 'delivered',
            failureClass: null,
            failureCode: null,
            nextAttemptAt: null,
          });
        },
      );
    });

    // The report can land between the operator's inspection and the command.
    it('refuses to requeue on a no-send confirmation once a report has proved the send', {
      meta: {
        ruleProof: {
          file: 'tests/shared/renewal-notice-provider-report-contract.ts',
          title:
            'refuses to requeue on a no-send confirmation once a report has proved the send',
        },
      },
    }, async () => {
      const { repository, id } = await noticeInFlight();
      await repository.markOutcomeUnknown({
        ...failure,
        id,
        failureClass: 'provider_outcome_unknown',
      });
      await repository.recordProviderOutcome({
        providerEventId: newEmailId(),
        deliveryId: id,
        outcome: bounced,
        observedAt: quarantinedAt,
      });
      const reported = await read(repository, id);

      await expect(
        repository.requeue({
          id,
          expectedAttemptCount: 1,
          reason: 'No email in the dashboard',
          requeuedBy: 'operator@example.com',
          requeuedAt: quarantinedAt,
          confirmedNoSend: true,
        }),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        message:
          'Renewal notice has a provider email ID, so it was sent; inspect that email before requeue',
      });
      await expect(read(repository, id)).resolves.toEqual(reported);
    });

    it('ignores a report that no tag or email ID ties to a notice', async () => {
      const { repository, id } = await noticeInFlight();
      const before = await read(repository, id);

      await expect(
        repository.recordProviderOutcome({
          providerEventId: newEmailId(),
          outcome: bounced,
          observedAt: reportedAt,
        }),
      ).resolves.toBe('unknown');
      await expect(
        repository.recordProviderOutcome({
          providerEventId: newEmailId(),
          deliveryId: randomUUID(),
          outcome: bounced,
          observedAt: reportedAt,
        }),
      ).resolves.toBe('unknown');

      await expect(read(repository, id)).resolves.toEqual(before);
    });

    // Only a report excuses an attempt that has lost its claim.
    describe('an attempt that lost its claim', () => {
      const conflict = {
        code: 'CONFLICT',
        message: 'Renewal notice delivery is not owned by this attempt',
      };
      const finishFirstAttempt = (
        repository: RenewalNoticeDeliveryRepository,
        id: string,
      ) =>
        repository.markAccepted({
          id,
          attemptId: 'attempt-1',
          providerEventId: newEmailId(),
          completedAt: quarantinedAt,
        });

      it('is refused once the quarantine has taken the notice', async () => {
        const { repository, id } = await noticeInFlight();
        await repository.markStaleProcessingUnknown({
          staleBefore: quarantinedAt,
          observedAt: quarantinedAt,
          limit: 100,
        });

        await expect(finishFirstAttempt(repository, id)).rejects.toMatchObject(
          conflict,
        );
      });

      it('is refused once it has already recorded its own result', async () => {
        const { repository, id } = await noticeInFlight();
        await finishFirstAttempt(repository, id);

        await expect(finishFirstAttempt(repository, id)).rejects.toMatchObject(
          conflict,
        );
      });

      it('is refused once it has already recorded a refusal, which is no report', async () => {
        const { repository, id } = await noticeInFlight();
        await repository.markTerminalFailure({
          ...failure,
          id,
          failureClass: 'provider_terminal_failure',
        });

        await expect(finishFirstAttempt(repository, id)).rejects.toMatchObject(
          conflict,
        );
      });

      it('is refused once a requeue has replaced its reported send', async () => {
        const { repository, id, claimAgain } = await requeuedNotice();

        await expect(finishFirstAttempt(repository, id)).rejects.toMatchObject(
          conflict,
        );

        await claimAgain();
        await repository.recordProviderOutcome({
          providerEventId: newEmailId(),
          deliveryId: id,
          outcome: delivered,
          observedAt: requeuedAt,
        });
        await expect(finishFirstAttempt(repository, id)).rejects.toMatchObject(
          conflict,
        );
      });
    });
  });
}
