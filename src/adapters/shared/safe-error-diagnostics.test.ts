import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApplicationError } from '@/src/application/errors';
import { projectSafeErrorDiagnostics } from './safe-error-diagnostics';

describe('projectSafeErrorDiagnostics', () => {
  it('projects only class, application code, SQLSTATE, and constraint from a cause chain', () => {
    const postgresError = Object.assign(
      new Error('duplicate key value exposes raw cause text'),
      {
        code: '23505',
        constraint: 'users_email_uq',
        detail: 'Key (email)=(sentinel@example.com) already exists',
        hint: 'raw hint',
        arbitrary: 'raw arbitrary value',
      },
    );
    const drizzleError = new DrizzleQueryError(
      'insert into users (email) values ($1)',
      ['sentinel@example.com'],
      postgresError,
    );
    const applicationError = Object.assign(
      new ApplicationError(
        'INTERNAL_ERROR',
        'Failed to ensure user row',
        undefined,
        { cause: drizzleError },
      ),
      { arbitrary: 'outer arbitrary value' },
    );

    const diagnostics = projectSafeErrorDiagnostics(applicationError);

    expect(diagnostics).toEqual({
      name: 'ApplicationError',
      code: 'INTERNAL_ERROR',
      sqlState: '23505',
      constraint: 'users_email_uq',
    });
    const serialized = JSON.stringify(diagnostics);
    expect(serialized).not.toContain('sentinel@example.com');
    expect(serialized).not.toContain('insert into users');
    expect(serialized).not.toContain('duplicate key');
    expect(serialized).not.toContain('raw hint');
    expect(serialized).not.toContain('arbitrary');
    expect(serialized).not.toContain('stack');
    expect(serialized).not.toContain('params');
  });

  // The production build shortens class names, for example to `q4`.
  it('names an error of ours by the name that it carries', () => {
    class Q4 extends ApplicationError {
      constructor() {
        super('INTERNAL_ERROR', 'raw message');
        this.name = 'BrokenReplyError';
      }
    }

    expect(projectSafeErrorDiagnostics(new Q4())).toEqual({
      name: 'BrokenReplyError',
      code: 'INTERNAL_ERROR',
    });
  });

  // DEBT-559: our own reply can fail its check, and only the log says where.
  it('names the fields that a check refused, and never what was in them', () => {
    const schema = z.object({
      email: z.string().max(3),
      rows: z.array(z.int()),
    });
    const refused = schema.safeParse({
      email: 'sentinel@example.com',
      rows: ['sentinel'],
      extra: 'sentinel',
    });

    const diagnostics = projectSafeErrorDiagnostics(
      new ApplicationError('INTERNAL_ERROR', 'raw message', undefined, {
        cause: refused.error,
      }),
    );

    expect(diagnostics).toEqual({
      name: 'ApplicationError',
      code: 'INTERNAL_ERROR',
      fields: ['email', 'rows'],
    });
  });

  it.each([
    ['holds a field too many', { id: 1, extra: 'sentinel' }],
    ['is missing', undefined],
  ])('names a reply as a whole when it %s', (_case, reply) => {
    const refused = z.strictObject({ id: z.int() }).safeParse(reply);

    const diagnostics = projectSafeErrorDiagnostics(
      new ApplicationError('INTERNAL_ERROR', 'raw message', undefined, {
        cause: refused.error,
      }),
    );

    expect(diagnostics).toEqual({
      name: 'ApplicationError',
      code: 'INTERNAL_ERROR',
      fields: ['_root'],
    });
  });

  it('reads no fields from another error that has issues', () => {
    const error = Object.assign(new TypeError('raw message'), {
      issues: [{ path: ['email'] }],
    });

    expect(projectSafeErrorDiagnostics(error)).toEqual({ name: 'TypeError' });
  });

  // It knows the check's errors by name and shape, so a lookalike gets in.
  it('drops what cannot be a field name from an error that calls itself ZodError', () => {
    const lookalike = Object.assign(new Error('raw message'), {
      name: 'ZodError',
      issues: [
        null,
        {},
        { path: [0] },
        { path: ['sentinel@example.com'] },
        { path: ['email', 'sentinel'] },
        { path: ['email'] },
      ],
    });

    expect(projectSafeErrorDiagnostics(lookalike)).toEqual({
      name: 'Error',
      fields: ['email'],
    });
  });

  it('projects an ordinary error class without its raw values', () => {
    const error = Object.assign(new TypeError('raw message'), {
      detail: 'raw detail',
    });

    expect(projectSafeErrorDiagnostics(error)).toEqual({
      name: 'TypeError',
    });
  });

  it('returns an empty projection for non-error values', () => {
    expect(
      projectSafeErrorDiagnostics({ raw: 'sentinel@example.com' }),
    ).toEqual({});
  });

  it('bounds traversal of a cyclic cause chain', () => {
    const cyclicError = new Error('raw cyclic message');
    Object.assign(cyclicError, { cause: cyclicError });

    expect(() => projectSafeErrorDiagnostics(cyclicError)).not.toThrow();
    expect(projectSafeErrorDiagnostics(cyclicError)).toEqual({
      name: 'Error',
    });
  });

  it('does not inspect causes beyond the traversal depth limit', () => {
    const tooDeepPostgresError = Object.assign(
      new Error('raw cause beyond the depth limit'),
      {
        code: '23505',
        constraint: 'too_deep_constraint',
      },
    );
    let causeChain: unknown = tooDeepPostgresError;
    for (let depth = 0; depth < 8; depth += 1) {
      causeChain = { cause: causeChain };
    }

    expect(projectSafeErrorDiagnostics(causeChain)).toEqual({});
  });

  it('does not throw when error proxy traps reject diagnostic reads', () => {
    const hostileError = new Proxy(
      {},
      {
        get() {
          throw new Error('raw get trap failure');
        },
        getPrototypeOf() {
          throw new Error('raw prototype trap failure');
        },
        has() {
          throw new Error('raw has trap failure');
        },
      },
    );

    expect(() => projectSafeErrorDiagnostics(hostileError)).not.toThrow();
    expect(projectSafeErrorDiagnostics(hostileError)).toEqual({});
  });

  it('keeps safe fields available when other error accessors throw', () => {
    const hostileError = new Error('raw hostile message');
    Object.defineProperties(hostileError, {
      cause: {
        get() {
          throw new Error('raw cause accessor failure');
        },
      },
      code: {
        get() {
          throw new Error('raw code accessor failure');
        },
      },
      constraint: {
        get() {
          throw new Error('raw constraint accessor failure');
        },
      },
      constraint_name: { value: 'safe_constraint_name' },
      constructor: {
        get() {
          throw new Error('raw constructor accessor failure');
        },
      },
    });

    expect(() => projectSafeErrorDiagnostics(hostileError)).not.toThrow();
    expect(projectSafeErrorDiagnostics(hostileError)).toEqual({
      constraint: 'safe_constraint_name',
    });
  });
});

describe('vendor diagnostics allow-list', () => {
  it('retains safe Stripe diagnostics through an application cause without raw text', () => {
    const cause = Object.assign(new Error('private Stripe response'), {
      type: 'StripeInvalidRequestError',
      code: 'resource_missing',
      requestId: 'req_synthetic123',
      statusCode: 404,
    });
    const diagnostics = projectSafeErrorDiagnostics(
      new ApplicationError('STRIPE_ERROR', 'private wrapper', undefined, {
        cause,
      }),
    );
    expect(diagnostics).toMatchObject({
      code: 'STRIPE_ERROR',
      vendorType: 'StripeInvalidRequestError',
      vendorCode: 'resource_missing',
      requestId: 'req_synthetic123',
      statusCode: 404,
    });
    expect(JSON.stringify(diagnostics)).not.toContain('private');
  });
  it('drops unreviewed vendor strings and malformed request identifiers', () => {
    expect(
      projectSafeErrorDiagnostics(
        Object.assign(new Error('private'), {
          type: 'private',
          code: 'customer_supplied_text',
          requestId: 'req_token?secret=private',
          statusCode: 999,
        }),
      ),
    ).toEqual({ name: 'Error' });
  });
  it('reports a five-letter network code as a network code, not a SQLSTATE', () => {
    expect(
      projectSafeErrorDiagnostics(
        Object.assign(new Error('private'), { code: 'EPIPE' }),
      ),
    ).toEqual({ name: 'Error', networkCode: 'EPIPE' });
  });
});
