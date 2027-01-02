import { describe, expect, it } from 'vitest';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { alertAfterReply } from './alert-after-reply';

// DEBT-559: the owner hears of a failure of ours, and whoever sent the request
// never waits for that.

function setup() {
  const alerts = new FakeOperationalAlerts();
  const logger = new FakeLogger();
  const afterReply: Array<() => Promise<void>> = [];
  const deps = {
    runAfterReply: async (work: () => Promise<void>) => {
      afterReply.push(work);
    },
    loadAlerts: async () => alerts,
    logger,
  };
  const reply = () => Promise.all(afterReply.map((work) => work()));
  return { alerts, logger, deps, reply };
}

describe('alertAfterReply', () => {
  it('raises the alert once the reply is out', async () => {
    const { alerts, deps, reply } = setup();

    await alertAfterReply('webhook_failed.stripe', deps);
    expect(alerts.raised).toEqual([]);

    await reply();
    expect(alerts.raised).toEqual([
      { kind: 'webhook_failed.stripe', count: 1 },
    ]);
  });

  it('never fails its caller, and logs it, when nothing can run after the reply', async () => {
    const { deps, logger } = setup();
    const broken = {
      ...deps,
      runAfterReply: async () => {
        throw new Error('outside a request');
      },
    };

    await expect(
      alertAfterReply('webhook_failed.stripe', broken),
    ).resolves.toBeUndefined();

    expect(logger.errorCalls).toEqual([
      {
        context: {
          alertKind: 'webhook_failed.stripe',
          error: expect.objectContaining({ name: 'Error' }),
        },
        msg: 'operational_alert_not_handed_over',
      },
    ]);
  });

  it('never fails its caller when the log is broken too', async () => {
    const { deps, logger } = setup();
    logger.error = () => {
      throw new Error('log stream closed');
    };
    const broken = {
      ...deps,
      runAfterReply: async () => {
        throw new Error('outside a request');
      },
    };

    await expect(
      alertAfterReply('webhook_failed.stripe', broken),
    ).resolves.toBeUndefined();
  });
});
