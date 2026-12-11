import { getPostgresErrorCode } from '@/src/adapters/repositories/postgres-errors';

// The rejections among settled results, each with the SQLSTATE in its cause
// chain. A mapped ApplicationError's own text does not say which database
// error it wraps, so a failed run would otherwise not name its cause.
export function describeRejections(
  results: readonly PromiseSettledResult<unknown>[],
): string[] {
  return results.flatMap((result) =>
    result.status === 'rejected'
      ? [
          `${String(result.reason)} [SQLSTATE ${getPostgresErrorCode(result.reason) ?? 'none'}]`,
        ]
      : [],
  );
}
