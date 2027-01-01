import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';

/** Runs an action, and reports an error that the action did not handle. */
export async function runReportedAsyncAction(input: {
  run: () => Promise<void>;
  onUnhandledError?: ((error: unknown) => void | Promise<void>) | undefined;
}): Promise<void> {
  try {
    await input.run();
  } catch (error) {
    // The caller owns error state; this prevents unhandled rejections.
    try {
      await input.onUnhandledError?.(error);
    } catch {
      // Reporter failures must not mask the original error.
    }
    console.error(
      'runReportedAsyncAction: unhandled error in run()',
      projectSafeErrorDiagnostics(error),
    );
  }
}
