import { describe, expect, it } from 'vitest';
import type { RenewalNoticeProviderOutcome } from '@/src/application/ports/repositories';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { processResendWebhook } from './resend-webhook-controller';

type Recorded = {
  providerEventId: string;
  deliveryId?: string | undefined;
  outcome: RenewalNoticeProviderOutcome;
  observedAt: Date;
};

function createDeps() {
  const recorded: Recorded[] = [];
  const logger = new FakeLogger();
  return {
    recorded,
    logger,
    deps: {
      recordProviderOutcome: {
        execute: async (input: Recorded) => {
          recorded.push(input);
          return 'recorded' as const;
        },
      },
      logger,
    },
  };
}

function emailEvent(type: string, data: Record<string, unknown> = {}) {
  return {
    type,
    created_at: '2026-09-30T12:05:00.000Z',
    data: {
      created_at: '2026-09-30T12:00:00.000Z',
      email_id: 'email_123',
      from: 'Addiction Boards <notices@addictionboards.com>',
      to: ['subscriber@example.com'],
      subject: 'Annual subscription reminder',
      ...data,
    },
  };
}

// DEBT-414 F07: Resend's report on a message, mapped to a notice outcome.
describe('processResendWebhook', () => {
  it.each([
    ['email.delivered', {}, { kind: 'delivered' }],
    [
      'email.bounced',
      { bounce: { type: 'Permanent', subType: 'General', message: 'x' } },
      {
        kind: 'failed',
        failureClass: 'provider_bounced',
        failureCode: 'Permanent',
      },
    ],
    [
      'email.failed',
      { failed: { reason: 'free text that may name the recipient' } },
      {
        kind: 'failed',
        failureClass: 'provider_send_failed',
        failureCode: 'failed',
      },
    ],
    [
      'email.suppressed',
      { suppressed: { type: 'OnAccountSuppressionList', message: 'x' } },
      {
        kind: 'failed',
        failureClass: 'provider_suppressed',
        failureCode: 'OnAccountSuppressionList',
      },
    ],
  ] as const)('records %s', async (type, data, outcome) => {
    const { deps, recorded } = createDeps();

    await processResendWebhook(deps, emailEvent(type, data));

    expect(recorded).toEqual([
      {
        providerEventId: 'email_123',
        outcome,
        observedAt: new Date('2026-09-30T12:05:00.000Z'),
      },
    ]);
  });

  // DEBT-414 F21: the tag names the notice, for a report that arrives before
  // the email's own ID is stored.
  it.each([
    ['email.delivered', {}],
    ['email.bounced', { bounce: { type: 'Permanent' } }],
    ['email.failed', {}],
    ['email.suppressed', { suppressed: { type: 'OnAccountSuppressionList' } }],
  ])('reads the notice a tagged %s names', async (type, data) => {
    const { deps, recorded } = createDeps();
    const deliveryId = crypto.randomUUID();

    await processResendWebhook(
      deps,
      emailEvent(type, {
        ...data,
        tags: { category: 'notice', renewal_notice_delivery_id: deliveryId },
      }),
    );

    expect(recorded).toEqual([
      expect.objectContaining({ providerEventId: 'email_123', deliveryId }),
    ]);
  });

  // Reports on every email the account sends arrive here, whoever tagged it.
  it.each([
    ['no tags', undefined],
    ['only other tags', { category: 'confirm_email' }],
    ['a tag that is not a row ID', { renewal_notice_delivery_id: 'notice-1' }],
    ['a tag of another type', { renewal_notice_delivery_id: 7 }],
    [
      'tags in the shape a send takes',
      [{ name: 'renewal_notice_delivery_id', value: 'x' }],
    ],
    ['tags that are not an object', 'renewal_notice_delivery_id'],
  ])(
    'still records a report with %s, naming no notice',
    async (_label, tags) => {
      const { deps, recorded } = createDeps();

      await processResendWebhook(deps, emailEvent('email.delivered', { tags }));

      expect(recorded).toEqual([
        {
          providerEventId: 'email_123',
          deliveryId: undefined,
          outcome: { kind: 'delivered' },
          observedAt: new Date('2026-09-30T12:05:00.000Z'),
        },
      ]);
    },
  );

  it.each([
    'email.sent',
    'email.delivery_delayed',
    'email.complained',
    'email.opened',
    'contact.created',
  ])('ignores %s', async (type) => {
    const { deps, recorded } = createDeps();

    await processResendWebhook(deps, {
      type,
      created_at: '2026-09-30T12:05:00.000Z',
      data: {},
    });

    expect(recorded).toEqual([]);
  });

  it.each([
    ['no email id', emailEvent('email.delivered', { email_id: '' })],
    [
      'no event time',
      { ...emailEvent('email.delivered'), created_at: 'yesterday' },
    ],
    ['no type', { data: {} }],
  ])(
    'rejects a report with %s as an invalid payload',
    async (_label, event) => {
      const { deps } = createDeps();

      await expect(processResendWebhook(deps, event)).rejects.toMatchObject({
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
    },
  );

  it('keeps a bounce type within the stored failure code length', async () => {
    const { deps, recorded } = createDeps();

    await processResendWebhook(
      deps,
      emailEvent('email.bounced', {
        bounce: { type: 'x'.repeat(300), subType: '', message: '' },
      }),
    );

    expect(recorded[0]?.outcome).toMatchObject({
      failureCode: 'x'.repeat(128),
    });
  });
});
