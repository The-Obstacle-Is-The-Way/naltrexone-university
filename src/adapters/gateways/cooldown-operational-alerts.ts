import type { RateLimiter } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type {
  OperationalAlert,
  OperationalAlertKind,
  OperationalAlertOutcome,
  OperationalAlerts,
  PageRequest,
} from '@/src/application/ports/operational-alerts';
import type { OperationalAlertEvent } from '../shared/operational-alert-events';
import { projectSafeErrorDiagnostics } from '../shared/safe-error-diagnostics';

export const OPERATIONAL_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX = 'operational-alert:';
// DEBT-559: each request of our pages has kinds of its own, and each of these
// groups shares a second limit. Any account can set off a refusal, so those
// must not use up what the failures, which are our own, have. Five name the
// requests to start with; the log has all.
const REQUEST_GROUPS = ['page_request_refused', 'page_request_failed'] as const;
type RequestGroup = (typeof REQUEST_GROUPS)[number];
const REQUEST_ALERTS_PER_WINDOW = 5;
// These have no limit but their own, so that no other alert can hide that
// nobody can subscribe, add a card or manage billing.
const PAYMENT_REQUESTS: ReadonlySet<string> = new Set<PageRequest>([
  'createCheckoutSession',
  'createPortalSession',
  'createTrialPaymentMethodSetupSession',
]);
// How long a server leaves the database alone about a request that failed
// while it did not answer. After that, the request can raise its own alert.
const DATABASE_RECOVERY_MS = 5 * 60 * 1000;
// The caller may be answering a user, and the limiter's database may be what
// is failing: past this, the shared cooldown counts as unavailable.
export const SHARED_COOLDOWN_TIMEOUT_MS = 1_000;
// The count itself goes on, and can still land. Then it keeps every server
// silent until the window ends, so a server that has not sent the alert yet
// waits this much longer for the answer. Nobody waits for that server: the
// alerts about failures go out after the reply.
const LATE_COUNT_TIMEOUT_MS = 10_000;

type SharedCooldown = 'held' | 'taken' | 'unavailable';

class SharedCooldownTimeout extends Error {
  constructor() {
    super('The shared cooldown did not answer in time');
    this.name = 'SharedCooldownTimeout';
  }
}

async function withinTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SharedCooldownTimeout()), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function sharedLimitOf(kind: OperationalAlertKind): RequestGroup | undefined {
  const [group, request = ''] = kind.split('.');
  return PAYMENT_REQUESTS.has(request)
    ? undefined
    : REQUEST_GROUPS.find((known) => known === group);
}

/** While the database does not answer, all of these fail. */
function needsTheDatabase(kind: OperationalAlertKind): boolean {
  return (
    kind.startsWith('page_request_failed.') ||
    kind.startsWith('webhook_failed.')
  );
}

// The limiter's fixed windows start at multiples of their length since the
// epoch.
function windowStart(nowMs: number): number {
  return nowMs - (nowMs % OPERATIONAL_ALERT_COOLDOWN_MS);
}

/**
 * The in-process cooldown. Containers are built per request, so production
 * shares one instance per server process.
 */
export class LocalAlertCooldown {
  private readonly lastAdmittedAt = new Map<OperationalAlertKind, number>();
  private refusedRequests = { window: 0, admitted: 0 };

  admit(kind: OperationalAlertKind, nowMs: number): boolean {
    const last = this.lastAdmittedAt.get(kind);
    if (last !== undefined && nowMs - last < OPERATIONAL_ALERT_COOLDOWN_MS) {
      return false;
    }
    this.lastAdmittedAt.set(kind, nowMs);
    return true;
  }

  /** An alert that did not go out now may do so from this time on. */
  holdUntil(kind: OperationalAlertKind, atMs: number): void {
    this.lastAdmittedAt.set(kind, atMs - OPERATIONAL_ALERT_COOLDOWN_MS);
  }

  admitRefusedRequest(nowMs: number): boolean {
    const window = windowStart(nowMs);
    if (window > this.refusedRequests.window) {
      this.refusedRequests = { window, admitted: 0 };
    }
    if (this.refusedRequests.admitted === REQUEST_ALERTS_PER_WINDOW) {
      return false;
    }
    this.refusedRequests.admitted += 1;
    return true;
  }
}

export type CooldownOperationalAlertsDeps = {
  rateLimiter: Pick<RateLimiter, 'limit'>;
  send: (event: OperationalAlertEvent) => Promise<void>;
  logger: Pick<Logger, 'error' | 'warn'>;
  now: () => Date;
  localCooldown: LocalAlertCooldown;
  keyPrefix: string;
};

// DEBT-505: two cooldowns per kind, each six hours. The in-process one is
// checked first and always holds. The shared one, a limit of one per fixed
// window on the Postgres limiter, makes it one event per kind per window
// across instances. When the limiter fails the event is still sent, tagged,
// since BUG-323's alert reports that same database failing; the in-process
// cooldown then bounds it to one per kind per instance.
export class CooldownOperationalAlerts implements OperationalAlerts {
  constructor(private readonly deps: CooldownOperationalAlertsDeps) {}

  async raise(alert: OperationalAlert): Promise<OperationalAlertOutcome> {
    const { localCooldown } = this.deps;
    try {
      const nowMs = this.deps.now().getTime();
      if (!localCooldown.admit(alert.kind, nowMs)) return 'suppressed';
      const counted = this.holdSharedLimits(alert.kind);
      const sharedCooldown = await this.sharedCooldownOnceCounted(
        counted,
        alert.kind,
        SHARED_COOLDOWN_TIMEOUT_MS,
      );
      if (sharedCooldown !== 'unavailable' || !needsTheDatabase(alert.kind)) {
        return await this.sendUnlessHeldBack(alert, sharedCooldown, nowMs);
      }

      localCooldown.holdUntil(alert.kind, nowMs + DATABASE_RECOVERY_MS);
      const databaseOutcome = await this.reportDatabaseOnce(nowMs);
      const lateCooldown = await this.sharedCooldownOnceCounted(
        counted,
        alert.kind,
        LATE_COUNT_TIMEOUT_MS,
      );
      if (lateCooldown === 'unavailable') return databaseOutcome;
      const outcome = await this.sendUnlessHeldBack(alert, lateCooldown, nowMs);
      return outcome === 'sent' ? outcome : databaseOutcome;
    } catch (error) {
      return this.sendFailed(alert.kind, error);
    }
  }

  private async reportDatabaseOnce(
    nowMs: number,
  ): Promise<OperationalAlertOutcome> {
    const kind = 'database_unavailable';
    if (!this.deps.localCooldown.admit(kind, nowMs)) return 'suppressed';
    try {
      await this.send(kind, 1, 'unavailable', nowMs);
      return 'sent';
    } catch (error) {
      return this.sendFailed(kind, error);
    }
  }

  private sendFailed(kind: OperationalAlertKind, error: unknown): 'failed' {
    try {
      this.deps.logger.error(
        { alertKind: kind, error: projectSafeErrorDiagnostics(error) },
        'operational_alert_send_failed',
      );
    } catch {
      // An alert that cannot be sent must not change the caller's outcome.
    }
    return 'failed';
  }

  private async sendUnlessHeldBack(
    { kind, count }: OperationalAlert,
    sharedCooldown: SharedCooldown,
    nowMs: number,
  ): Promise<'sent' | 'suppressed'> {
    const { localCooldown } = this.deps;
    if (
      sharedCooldown === 'taken' ||
      (sharedLimitOf(kind) === 'page_request_refused' &&
        !localCooldown.admitRefusedRequest(nowMs))
    ) {
      localCooldown.holdUntil(
        kind,
        windowStart(nowMs) + OPERATIONAL_ALERT_COOLDOWN_MS,
      );
      return 'suppressed';
    }
    localCooldown.holdUntil(kind, nowMs + OPERATIONAL_ALERT_COOLDOWN_MS);
    await this.send(kind, count, sharedCooldown, nowMs);
    return 'sent';
  }

  private send(
    kind: OperationalAlertKind,
    count: number,
    sharedCooldown: OperationalAlertEvent['sharedCooldown'],
    nowMs: number,
  ): Promise<void> {
    return this.deps.send({
      kind,
      count,
      sharedCooldown,
      // The same window that the shared cooldown counted it in.
      window: new Date(windowStart(nowMs)).toISOString(),
    });
  }

  private async sharedCooldownOnceCounted(
    counted: Promise<boolean>,
    kind: OperationalAlertKind,
    timeoutMs: number,
  ): Promise<SharedCooldown> {
    try {
      const isHeld = await withinTimeout(counted, timeoutMs);
      return isHeld ? 'held' : 'taken';
    } catch (error) {
      this.deps.logger.warn(
        { alertKind: kind, error: projectSafeErrorDiagnostics(error) },
        'operational_alert_shared_cooldown_unavailable',
      );
      return 'unavailable';
    }
  }

  private async holdSharedLimits(kind: OperationalAlertKind): Promise<boolean> {
    if (!(await this.holdSharedLimit(kind, 1))) return false;
    const group = sharedLimitOf(kind);
    return !group || this.holdSharedLimit(group, REQUEST_ALERTS_PER_WINDOW);
  }

  private async holdSharedLimit(key: string, limit: number): Promise<boolean> {
    const result = await this.deps.rateLimiter.limit({
      key: `${this.deps.keyPrefix}${key}`,
      limit,
      windowMs: OPERATIONAL_ALERT_COOLDOWN_MS,
    });
    return result.success;
  }
}
