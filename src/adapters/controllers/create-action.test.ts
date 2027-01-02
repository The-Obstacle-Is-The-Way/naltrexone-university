import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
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

  // DEBT-559: the database would fail, and a made-up request would count as a
  // failure of our own.
  it.each([
    ['a NUL character', 'a\u0000b'],
    ['half of a surrogate pair', 'a\uD83D'],
  ])('refuses text with %s, and names the field', async (_case, text) => {
    const execute = vi.fn(async () => ({}));
    const reported: string[] = [];
    const action = createAction({
      action: 'getNextQuestion',
      schema: z.object({ filters: z.object({ tags: z.array(z.string()) }) }),
      getDeps: async () => ({}),
      execute,
    });

    const reply = await action(
      { filters: { tags: ['opioids', text] } },
      {},
      {
        reportFailure: async () => void reported.push('failed'),
        reportRefusal: async ({ fields }) => void reported.push(...fields),
      },
    );

    expect(reply).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid input',
        fieldErrors: { filters: ['Has characters that cannot be stored'] },
      },
    });
    expect(reported).toEqual(['filters']);
    expect(execute).not.toHaveBeenCalled();
  });

  it('takes any other text as it is, such as an emoji or a line break', async () => {
    const action = createAction({
      action: 'getTags',
      schema: z.object({ comment: z.string().nullish() }),
      getDeps: async () => ({}),
      execute: async (input: { comment?: string | null | undefined }) => input,
    });
    const comment = 'Dose\n\t“5 µg” \u{1F48A} \uFFFD 100% \\ é';

    await expect(action({ comment }, {})).resolves.toEqual({
      ok: true,
      data: { comment },
    });
    await expect(action({ comment: null }, {})).resolves.toEqual({
      ok: true,
      data: { comment: null },
    });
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
  });

  // DEBT-559: the fault is ours, whoever sent it.
  describe('a failed request', () => {
    async function send(execute: () => Promise<unknown>) {
      const failed: string[] = [];
      const refused: RefusedRequest[] = [];
      const logger = new FakeLogger();
      const action = createAction({
        action: 'setBookmark',
        schema: z.object({}).strict(),
        getDeps: async () => ({}),
        execute,
      });
      const reply = await action(
        {},
        {},
        {
          logger,
          reportFailure: async (request) => {
            failed.push(request);
          },
          reportRefusal: async (refusal) => {
            refused.push(refusal);
          },
        },
      );
      return { reply, failed, refused, logger };
    }

    it.each([
      ['something that nobody expected', new Error('boom')],
      ['a failure of our own', new ApplicationError('INTERNAL_ERROR', 'Row')],
      ['a failure at Stripe', new ApplicationError('STRIPE_ERROR', 'Down')],
    ])('is reported after %s', async (_case, error) => {
      const { failed, refused } = await send(async () => {
        throw error;
      });

      expect(failed).toEqual(['setBookmark']);
      expect(refused).toEqual([]);
    });

    it.each([
      'UNAUTHENTICATED',
      'ALREADY_SUBSCRIBED',
      'UNSUBSCRIBED',
      'VALIDATION_ERROR',
      'NOT_FOUND',
      'CONFLICT',
      'RATE_LIMITED',
    ] as const)('is not what a learner meets with %s', async (code) => {
      const { failed } = await send(async () => {
        throw new ApplicationError(code, 'No');
      });

      expect(failed).toEqual([]);
    });

    // Next throws this during a build, to learn that a page is dynamic.
    it("is not Next's own signal about a dynamic page", async () => {
      const { failed } = await send(async () => {
        throw Object.assign(new Error('Dynamic server usage'), {
          digest: 'DYNAMIC_SERVER_USAGE',
        });
      });

      expect(failed).toEqual([]);
    });

    it('is a reply of ours that breaks our own check, not a refusal', async () => {
      const replySchema = z.object({ rows: z.array(z.string()) });

      const { reply, failed, refused, logger } = await send(async () =>
        replySchema.parse({ rows: [1] }),
      );

      expect(reply).toEqual({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
      });
      expect(failed).toEqual(['setBookmark']);
      expect(refused).toEqual([]);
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

    it('is reported before the visitor has their reply', async () => {
      const report = createDeferred<void>();
      let replied = false;
      const action = createAction({
        action: 'setBookmark',
        schema: z.object({}).strict(),
        getDeps: async (): Promise<object> => {
          throw new Error('no database');
        },
        execute: async () => ({}),
      });
      const reply = action({}, {}, { reportFailure: () => report.promise });
      void reply.then(() => {
        replied = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(replied).toBe(false);

      report.resolve();
      await expect(reply).resolves.toMatchObject({ ok: false });
    });
  });

  // DEBT-559: met once, it is ordinary. The report counts how often.
  it.each([
    [
      'changed terms',
      ApplicationConflictReasons.SubscriptionOfferChanged,
      ['createCheckoutSession'],
    ],
    [
      'any other reason',
      ApplicationConflictReasons.ConcurrentRequestInProgress,
      [],
    ],
  ])(
    'reports a refusal for %s as it should',
    async (_case, reason, expected) => {
      const reported: string[] = [];
      const action = createAction({
        action: 'createCheckoutSession',
        schema: z.object({}).strict(),
        getDeps: async () => ({}),
        execute: async () => {
          throw new ApplicationError('CONFLICT', 'Changed', undefined, {
            details: { reason },
          });
        },
      });

      await action(
        {},
        {},
        {
          reportChangedOffer: async (request) => {
            reported.push(request);
          },
        },
      );

      expect(reported).toEqual(expected);
    },
  );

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
