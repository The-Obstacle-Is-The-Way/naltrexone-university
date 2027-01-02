import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { logger as appLogger } from '@/lib/logger';
import type { RefusedRequest } from '@/lib/report-refused-request';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { createAction } from '@/src/adapters/controllers/create-action';
import {
  ApplicationConflictReasons,
  ApplicationError,
} from '@/src/application/errors';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

describe('createAction', () => {
  it('returns VALIDATION_ERROR when input fails schema', async () => {
    const getDeps = vi.fn(async () => ({ value: 'deps' }));
    const execute = vi.fn(async () => ({ ok: true }) as const);

    const action = createAction({
      action: 'getTags',
      schema: z.object({ id: z.string().uuid() }).strict(),
      getDeps,
      execute,
    });

    const result = await action({ id: 'not-a-uuid' });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('VALIDATION_ERROR');
      expect(result.error.fieldErrors).toEqual({
        id: expect.any(Array),
      });
    }

    expect(getDeps).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('returns ok(result) when execute succeeds', async () => {
    type Deps = { value: string };
    const deps: Deps = { value: 'deps' };

    const getDeps = vi.fn(
      async (passedDeps?: Deps): Promise<Deps> => passedDeps ?? deps,
    );

    const execute = vi.fn(async (input: { name: string }, d: Deps) => {
      return { message: `${input.name}:${d.value}` };
    });

    const action = createAction({
      action: 'getTags',
      schema: z.object({ name: z.string().min(1) }).strict(),
      getDeps,
      execute,
    });

    const result = await action({ name: 'hi' }, deps);

    expect(result).toEqual({
      ok: true,
      data: { message: 'hi:deps' },
    } satisfies ActionResult<{ message: string }>);

    expect(getDeps).toHaveBeenCalledWith(deps, undefined);
    expect(execute).toHaveBeenCalledWith({ name: 'hi' }, deps, {
      depsSource: 'injected',
    });
  });

  it('passes default_container depsSource when loading deps from the default resolver', async () => {
    const getDeps = vi.fn(async () => ({ value: 'container-deps' }));
    const execute = vi.fn(async () => ({ ok: true }) as const);

    const action = createAction({
      action: 'getTags',
      schema: z.object({}).strict(),
      getDeps,
      execute,
    });

    await action({});

    expect(getDeps).toHaveBeenCalledWith(undefined, undefined);
    expect(execute).toHaveBeenCalledWith(
      {},
      { value: 'container-deps' },
      { depsSource: 'default_container' },
    );
  });

  it('passes custom_container depsSource when using a loadContainer override', async () => {
    const getDeps = vi.fn(async () => ({ value: 'custom-container-deps' }));
    const execute = vi.fn(async () => ({ ok: true }) as const);
    const logger = new FakeLogger();

    const action = createAction({
      action: 'getTags',
      schema: z.object({}).strict(),
      getDeps,
      execute,
    });

    await action({}, undefined, {
      loadContainer: async () => ({}) as never,
      logger,
    });

    expect(getDeps).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ loadContainer: expect.any(Function), logger }),
    );
    expect(execute).toHaveBeenCalledWith(
      {},
      { value: 'custom-container-deps' },
      { depsSource: 'custom_container' },
    );
  });

  it('maps ApplicationError via handleError', async () => {
    const action = createAction({
      action: 'getTags',
      schema: z.object({}).strict(),
      getDeps: async () => ({}),
      execute: async () => {
        throw new ApplicationError('NOT_FOUND', 'Missing');
      },
    });

    await expect(action({})).resolves.toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Missing' },
    });
  });

  it('maps unknown errors to INTERNAL_ERROR via handleError', async () => {
    const action = createAction({
      action: 'getTags',
      schema: z.object({}).strict(),
      getDeps: async () => ({}),
      execute: async () => {
        throw new Error('boom');
      },
    });

    await expect(action({})).resolves.toMatchObject({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
    });
  });

  it('uses options.logger when mapping unknown errors', async () => {
    const fakeLogger = new FakeLogger();
    const action = createAction({
      action: 'getTags',
      schema: z.object({}).strict(),
      getDeps: async () => ({}),
      execute: async () => {
        throw new Error('boom');
      },
    });

    await expect(
      action({}, undefined, { logger: fakeLogger }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
    });

    expect(fakeLogger.errorCalls).toHaveLength(1);
    expect(fakeLogger.errorCalls[0]?.msg).toBe('Unhandled error in controller');
  });

  // DEBT-559: our own page sent this, so the page is broken.
  describe('a refused request', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const schema = z.object({ id: z.uuid() }).strict();
    const input = { id: '11111111-1111-4111-8111-111111111111' };

    async function refusalsReported(
      config: { execute?: () => Promise<never> },
      sent: z.input<typeof schema>,
    ) {
      const reported: RefusedRequest[] = [];
      const action = createAction({
        action: 'setBookmark',
        schema,
        getDeps: async () => ({}),
        execute: async () => ({}),
        ...config,
      });
      const reply = await action(
        sent,
        {},
        {
          reportRefusal: async (refused) => {
            reported.push(refused);
          },
        },
      );
      expect(reply.ok).toBe(false);
      return reported;
    }

    it('is reported with its name and the fields that the input check refused', async () => {
      await expect(refusalsReported({}, { id: 'not-a-uuid' })).resolves.toEqual(
        [{ request: 'setBookmark', message: 'Invalid input', fields: ['id'] }],
      );
    });

    it('is reported when a use case refused it', async () => {
      const execute = async () => {
        throw new ApplicationError('VALIDATION_ERROR', 'Not in this session');
      };

      await expect(refusalsReported({ execute }, input)).resolves.toEqual([
        { request: 'setBookmark', message: 'Not in this session', fields: [] },
      ]);
    });

    it.each([
      [
        'a refusal that a correct page can meet, which has a reason',
        new ApplicationError('VALIDATION_ERROR', 'Changed', undefined, {
          details: {
            reason: ApplicationConflictReasons.SubscriptionOfferChanged,
          },
        }),
      ],
      ['something that is not there', new ApplicationError('NOT_FOUND', 'No')],
      ['a conflict', new ApplicationError('CONFLICT', 'Ended')],
      ['a failure of our own', new Error('boom')],
    ])('is not %s', async (_case, error) => {
      const execute = async () => {
        throw error;
      };

      await expect(refusalsReported({ execute }, input)).resolves.toEqual([]);
    });

    it('is not a reply of ours that breaks our own check, which is our failure', async () => {
      const replySchema = z.object({ rows: z.array(z.string()) });
      const reported: RefusedRequest[] = [];
      const logger = new FakeLogger();
      const action = createAction({
        action: 'setBookmark',
        schema,
        getDeps: async () => ({}),
        execute: async () => replySchema.parse({ rows: [1] }),
      });

      const reply = await action(
        input,
        {},
        {
          logger,
          reportRefusal: async (refused) => {
            reported.push(refused);
          },
        },
      );

      expect(reply).toEqual({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
      });
      expect(reported).toEqual([]);
      expect(logger.errorCalls).toEqual([
        {
          context: {
            action: 'setBookmark',
            err: expect.objectContaining({
              code: 'INTERNAL_ERROR',
              fields: ['rows'],
            }),
          },
          msg: 'Unhandled error in controller',
        },
      ]);
    });

    // A test or a script brings its own dependencies. The app's own report
    // would count its refusals among those that email the owner.
    it.each([
      ['reported by the app when the app answers it', [], 1],
      ['left to a caller that brings its own dependencies', [{}], 0],
      [
        'left to a caller that brings its own container',
        [undefined, { loadContainer: async () => ({}) as never }],
        0,
      ],
    ] as const)('is %s', async (_case, caller, reports) => {
      const warn = vi.spyOn(appLogger, 'warn').mockImplementation(() => {});
      const action = createAction({
        action: 'setBookmark',
        schema,
        getDeps: async () => ({}),
        execute: async () => ({}),
      });

      await action({ id: 'not-a-uuid' }, ...caller);

      expect(warn).toHaveBeenCalledTimes(reports);
    });

    it('is reported before the visitor has their reply', async () => {
      const report = createDeferred<void>();
      let replied = false;
      const action = createAction({
        action: 'setBookmark',
        schema,
        getDeps: async () => ({}),
        execute: async () => ({}),
      });
      const reply = action(
        { id: 'not-a-uuid' },
        {},
        { reportRefusal: () => report.promise },
      );
      void reply.then(() => {
        replied = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(replied).toBe(false);

      report.resolve();
      await expect(reply).resolves.toMatchObject({ ok: false });
    });

    it('leaves the reply as it was when the report fails', async () => {
      const action = createAction({
        action: 'setBookmark',
        schema,
        getDeps: async () => ({}),
        execute: async () => ({}),
      });

      await expect(
        action(
          { id: 'not-a-uuid' },
          {},
          {
            reportRefusal: async () => {
              throw new Error('report failed');
            },
          },
        ),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid input' },
      });
    });
  });

  describe('in a production build', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    // Only the 'use server' wrappers face clients, and they pass only the
    // input (BUG-324). So a server-side caller's dependencies and logger reach
    // the action in every build.
    it('uses the dependencies and logger a server-side caller passes', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      const logger = new FakeLogger();
      const getDeps = vi.fn(
        async (deps?: { value: string }) => deps ?? { value: 'container' },
      );
      const action = createAction({
        action: 'getTags',
        schema: z.object({}).strict(),
        getDeps,
        execute: async () => {
          throw new Error('checkout failed');
        },
      });

      await action({}, { value: 'server' }, { logger });

      expect(getDeps).toHaveBeenCalledWith({ value: 'server' }, { logger });
      expect(logger.errorCalls).toHaveLength(1);
    });
  });
});
