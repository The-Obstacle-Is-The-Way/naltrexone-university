import type { z } from 'zod';

const NUL = '\u0000';

/**
 * Whether Postgres can hold this text. It cannot hold a NUL character, and its
 * jsonb cannot hold half of a surrogate pair.
 */
export function isStorableText(text: string): boolean {
  return !text.includes(NUL) && text.isWellFormed();
}

/**
 * Refuses a request with text that Postgres cannot hold. None of our pages
 * sends any. Without this check the database would fail, and a made-up request
 * would count as a failure of our own.
 */
export function refuseUnstorableText(
  value: unknown,
  ctx: z.RefinementCtx,
  path: string[] = [],
): void {
  if (typeof value === 'string') {
    if (!isStorableText(value)) {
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
