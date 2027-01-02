import type { z } from 'zod';

const NUL = '\u0000';

/**
 * Refuses text that Postgres cannot hold: with a NUL character, or with half of
 * a surrogate pair, which jsonb does not take. None of our pages sends either.
 * Without this check the database would fail, and a made-up request would count
 * as a failure of our own.
 */
export function refuseUnstorableText(
  value: unknown,
  ctx: z.RefinementCtx,
  path: string[] = [],
): void {
  if (typeof value === 'string') {
    if (value.includes(NUL) || !value.isWellFormed()) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: 'Has characters that cannot be stored',
      });
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, part] of Object.entries(value)) {
      refuseUnstorableText(part, ctx, [...path, key]);
    }
  }
}
