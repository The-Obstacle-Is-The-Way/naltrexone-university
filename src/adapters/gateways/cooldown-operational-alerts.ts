import type { RateLimiter } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type {
  OperationalAlert,
  OperationalAlertKind,
  OperationalAlertOutcome,
  OperationalAlerts,
} from '@/src/application/ports/operational-alerts';
import type { OperationalAlertEvent } from '../shared/operational-alert-events';
import { projectSafeErrorDiagnostics } from '../shared/safe-error-diagnostics';

export const OPERATIONAL_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX = 'operational-alert:';
// DEBT-559: any account can set off an alert about a refused request, so these
// share a second limit. Five name the requests to start with; the log has all.
const REFUSED_REQUESTS = 'page_request_refused';
const REFUSED_REQUEST_ALERTS_PER_WINDOW = 5;
// These have no limit but their own, so that no other alert can hide that
// nobody can subscribe, add a card or manage billing.
const PAYMENT_REQUESTS: ReadonlySet<OperationalAlertKind> = new Set([
  'page_request_refused.createCheckoutSession',
  'page_request_refused.createPortalSession',
  'page_request_refused.createTrialPaymentMethodSetupSession',
]);
// The caller may be answering a user, and the limiter's database may be what
// is failing: past this, the shared cooldown counts as unavailable.
export const SHARED_COOLDOWN_TIMEOUT_MS = 1_000;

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

function sharesTheLimit(kind: OperationalAlertKind): boolean {
  return kind.startsWith(`${REFUSED_REQUESTS}.`) && !PAYMENT_REQUESTS.has(kind);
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
  private readonly refusedRequestsByWindow = new Map<number, number>();

  admit(kind: OperationalAlertKind, nowMs: number): boolean {
    const last = this.lastAdmittedAt.get(kind);
    if (last !== undefined && nowMs - last < OPERATIONAL_ALERT_COOLDOWN_MS) {
      return false;
    }
    this.lastAdmittedAt.set(kind, nowMs);
    return true;
  }

  /** After an alert is held back, a new one may go out in the next window. */
  holdForThisWindow(kind: OperationalAlertKind, nowMs: number): void {
    this.lastAdmittedAt.set(kind, windowStart(nowMs));
  }

  admitRefusedRequest(nowMs: number): boolean {
    // An alert can wait for the shared limiter until the next window has begun.
    // It still counts in its own, so both counts stay: four numbers a day.
    const window = windowStart(nowMs);
    const admitted = this.refusedRequestsByWindow.get(window) ?? 0;
    if (admitted === REFUSED_REQUEST_ALERTS_PER_WINDOW) return false;
    this.refusedRequestsByWindow.set(window, admitted + 1);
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
// cooldown then bounds it to one per kind per instance. For refused page
// requests, the limit that they share holds then too, counted per instance.
export class CooldownOperationalAlerts implements OperationalAlerts {
  constructor(private readonly deps: CooldownOperationalAlertsDeps) {}

  async raise(alert: OperationalAlert): Promise<OperationalAlertOutcome> {
    try {
      const nowMs = this.deps.now().getTime();
      if (!this.deps.localCooldown.admit(alert.kind, nowMs)) {
        return 'suppressed';
      }
      const sharedCooldown = await this.takeSharedCooldown(alert.kind);
      if (
        sharedCooldown === 'taken' ||
        (sharesTheLimit(alert.kind) &&
          !this.deps.localCooldown.admitRefusedRequest(nowMs))
      ) {
        this.deps.localCooldown.holdForThisWindow(alert.kind, nowMs);
        return 'suppressed';
      }
      await this.deps.send({
        kind: alert.kind,
        count: alert.count,
        sharedCooldown,
        // The window that the alert began in. The shared limits read the clock
        // again, so one raised just as it ends can count in the next.
        window: new Date(windowStart(nowMs)).toISOString(),
      });
      return 'sent';
    } catch (error) {
      try {
        this.deps.logger.error(
          { alertKind: alert.kind, error: projectSafeErrorDiagnostics(error) },
          'operational_alert_send_failed',
        );
      } catch {
        // An alert that cannot be sent must not change the caller's outcome.
      }
      return 'failed';
    }
  }

  private async takeSharedCooldown(
    kind: OperationalAlertKind,
  ): Promise<'held' | 'taken' | 'unavailable'> {
    try {
      const held = await withinTimeout(
        this.holdSharedLimits(kind),
        SHARED_COOLDOWN_TIMEOUT_MS,
      );
      return held ? 'held' : 'taken';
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
    return (
      !sharesTheLimit(kind) ||
      this.holdSharedLimit(REFUSED_REQUESTS, REFUSED_REQUEST_ALERTS_PER_WINDOW)
    );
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
