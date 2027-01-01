import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type {
  OperationalAlertKind,
  OperationalAlerts,
} from '@/src/application/ports/operational-alerts';

// DEBT-505: an alert raised after the visitor has their response. It never
// rejects.
export async function raiseOperationalAlert(
  loadAlerts: () => Promise<OperationalAlerts>,
  kind: OperationalAlertKind,
): Promise<void> {
  try {
    const alerts = await loadAlerts();
    await alerts.raise({ kind, count: 1 });
  } catch (error) {
    console.error({
      event: 'operational_alert_unavailable',
      error: projectSafeErrorDiagnostics(error),
    });
  }
}

// The production alerts: the container's, which share one in-process
// cooldown per server process.
export async function loadContainerOperationalAlerts(): Promise<OperationalAlerts> {
  const { createContainer } = await import('@/lib/container');
  return createContainer().createOperationalAlerts();
}
