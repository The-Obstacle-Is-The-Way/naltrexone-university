import { describe, expect, it } from 'vitest';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { reportRefusedRequest } from './report-refused-request';

// DEBT-559: a page of ours sent something the server does not accept, so its
// button is broken. The owner hears of it, and the visitor's reply never waits.

const refused = {
  request: 'setBookmark',
  message: 'Invalid input',
  fields: ['questionId'],
} as const;

function setup(overrides: { signedIn?: boolean } = {}) {
  const alerts = new FakeOperationalAlerts();
  const logger = new FakeLogger();
  const afterReply: Array<() => Promise<void>> = [];
  const deps = {
    getSessionClerkUserId: async () =>
      (overrides.signedIn ?? true) ? 'user_signed_in' : null,
    runAfterReply: async (work: () => Promise<void>) => {
      afterReply.push(work);
    },
    loadAlerts: async () => alerts,
    logger,
  };
  const reply = () => Promise.all(afterReply.map((work) => work()));
  return { alerts, logger, deps, reply };
}

describe('reportRefusedRequest', () => {
  it('raises an alert that names the request, once the visitor has their reply', async () => {
    const { alerts, deps, reply } = setup();

    await reportRefusedRequest(refused, deps);
    expect(alerts.raised).toEqual([]);

    await reply();
    expect(alerts.raised).toEqual([
      { kind: 'page_request_refused.setBookmark', count: 1 },
    ]);
  });

  it('logs the request, our own message and the names of the fields', async () => {
    const { deps, logger } = setup();

    await reportRefusedRequest(refused, deps);

    expect(logger.warnCalls).toEqual([
      { context: refused, msg: 'page_request_refused' },
    ]);
  });

  // Anyone can send a made-up request to a public page.
  it('only logs a request from a visitor who is not signed in', async () => {
    const { alerts, deps, logger, reply } = setup({ signedIn: false });

    await reportRefusedRequest(refused, deps);
    await reply();

    expect(alerts.raised).toEqual([]);
    expect(logger.warnCalls).toHaveLength(1);
  });

  it('never fails its caller when the log is broken too', async () => {
    const { deps } = setup();
    const broken = () => {
      throw new Error('log stream closed');
    };

    await expect(
      reportRefusedRequest(refused, {
        ...deps,
        logger: { warn: broken, error: broken },
      }),
    ).resolves.toBeUndefined();
  });

  it.each([
    [
      'the sign-in check fails',
      {
        getSessionClerkUserId: async () => {
          throw new Error('no Clerk middleware');
        },
      },
    ],
    [
      'nothing can run after the reply',
      {
        runAfterReply: async () => {
          throw new Error('outside a request');
        },
      },
    ],
  ])('never fails its caller, and logs it, when %s', async (_case, broken) => {
    const { deps, logger } = setup();

    await expect(
      reportRefusedRequest(refused, { ...deps, ...broken }),
    ).resolves.toBeUndefined();

    expect(logger.errorCalls).toEqual([
      {
        context: {
          request: 'setBookmark',
          error: expect.objectContaining({ name: 'Error' }),
        },
        msg: 'page_request_refusal_not_reported',
      },
    ]);
  });
});
