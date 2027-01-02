import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/db/schema';
import {
  CooldownOperationalAlerts,
  LocalAlertCooldown,
  OPERATIONAL_ALERT_COOLDOWN_MS,
} from '@/src/adapters/gateways/cooldown-operational-alerts';
import { DrizzleRateLimiter } from '@/src/adapters/gateways/drizzle-rate-limiter';
import type { OperationalAlertEvent } from '@/src/adapters/shared/operational-alert-events';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
} from './helpers';

const { db, sql } = createIntegrationDb();
const cleanup = createCleanupState();

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

// One fixed instant inside a single six-hour window, so a run that crosses a
// window boundary cannot see two windows.
const insideOneWindow = new Date(
  Math.floor(Date.now() / OPERATIONAL_ALERT_COOLDOWN_MS) *
    OPERATIONAL_ALERT_COOLDOWN_MS +
    60_000,
);

function uniqueKeyPrefix(): string {
  const keyPrefix = `operational-alert-test-${randomUUID()}:`;
  cleanup.rateLimitKeys.push(`${keyPrefix}renewal_notice_outcome_unknown`);
  return keyPrefix;
}

// Each instance has its own in-process cooldown, as a separate server process
// or a restarted one would.
function serverInstance(keyPrefix: string, sent: OperationalAlertEvent[]) {
  return new CooldownOperationalAlerts({
    rateLimiter: new DrizzleRateLimiter(db, () => insideOneWindow),
    send: async (event) => {
      sent.push(event);
    },
    logger: new FakeLogger(),
    now: () => insideOneWindow,
    localCooldown: new LocalAlertCooldown(),
    keyPrefix,
  });
}

describe('operational alert cooldown on Postgres', () => {
  it('sends one event when eight instances raise the same kind at once', async () => {
    const keyPrefix = uniqueKeyPrefix();
    const sent: OperationalAlertEvent[] = [];

    await Promise.all(
      Array.from({ length: 8 }, () =>
        serverInstance(keyPrefix, sent).raise({
          kind: 'renewal_notice_outcome_unknown',
          count: 1,
        }),
      ),
    );

    expect(sent).toEqual([
      {
        kind: 'renewal_notice_outcome_unknown',
        count: 1,
        sharedCooldown: 'held',
        window: new Date(insideOneWindow.getTime() - 60_000).toISOString(),
      },
    ]);
  });

  it('keeps the window across a restart', async () => {
    const keyPrefix = uniqueKeyPrefix();
    const sent: OperationalAlertEvent[] = [];
    const alert = { kind: 'renewal_notice_outcome_unknown', count: 1 } as const;

    await serverInstance(keyPrefix, sent).raise(alert);
    await serverInstance(keyPrefix, sent).raise(alert);

    expect(sent).toHaveLength(1);
  });

  // DEBT-559: the count goes on after the server has stopped waiting for it, and
  // keeps every other server silent.
  it('still names what failed when the count had to wait for a lock', async () => {
    const keyPrefix = `operational-alert-test-${randomUUID()}:`;
    const alert = { kind: 'webhook_failed.stripe', count: 1 } as const;
    const key = `${keyPrefix}${alert.kind}`;
    cleanup.rateLimitKeys.push(key);
    const sent: OperationalAlertEvent[] = [];
    const kindsSent = () => sent.map((event) => event.kind);
    const isLocked = createDeferred<void>();
    const unlock = createDeferred<void>();
    const elsewhere = createIntegrationDb();
    const other = elsewhere.db.transaction(async (tx) => {
      await tx.insert(schema.rateLimits).values({
        key,
        windowStart: new Date(insideOneWindow.getTime() - 60_000),
        count: 1,
      });
      isLocked.resolve();
      await unlock.promise;
      tx.rollback();
    });
    await isLocked.promise;

    const raised = serverInstance(keyPrefix, sent).raise(alert);
    await vi.waitFor(
      () => expect(kindsSent()).toEqual(['database_unavailable']),
      { timeout: 4_000 },
    );
    unlock.resolve();
    await expect(other).rejects.toThrow('Rollback');
    await closeConnection(elsewhere.sql);
    await raised;
    await expect(serverInstance(keyPrefix, sent).raise(alert)).resolves.toBe(
      'suppressed',
    );

    expect(kindsSent()).toEqual(['database_unavailable', alert.kind]);
  });

  // DEBT-559: one account can send a made-up request of every kind. That must
  // not use up the five that real failures have.
  it('sends five alerts about refused requests in a window, no sixth, and then still five about failed ones', async () => {
    const keyPrefix = `operational-alert-test-${randomUUID()}:`;
    const requests = [
      'setBookmark',
      'rateQuestion',
      'submitAnswer',
      'getNextQuestion',
      'startPracticeSession',
      'endPracticeSession',
    ] as const;
    const sent: OperationalAlertEvent[] = [];
    const outcomesOf = async (
      group: 'page_request_refused' | 'page_request_failed',
    ) => {
      cleanup.rateLimitKeys.push(
        `${keyPrefix}${group}`,
        ...requests.map((name) => `${keyPrefix}${group}.${name}`),
      );
      const outcomes: string[] = [];
      for (const name of [...requests.slice(0, 1), ...requests]) {
        outcomes.push(
          await serverInstance(keyPrefix, sent).raise({
            kind: `${group}.${name}`,
            count: 1,
          }),
        );
      }
      return outcomes;
    };

    // The first is raised twice: a repeat does not use up the five.
    const fiveOfSix = [
      'sent',
      'suppressed',
      'sent',
      'sent',
      'sent',
      'sent',
      'suppressed',
    ];
    expect(await outcomesOf('page_request_refused')).toEqual(fiveOfSix);
    expect(await outcomesOf('page_request_failed')).toEqual(fiveOfSix);
    expect(sent).toHaveLength(10);
  });
});
