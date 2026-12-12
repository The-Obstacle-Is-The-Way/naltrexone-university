import { readFileSync } from 'node:fs';
import { globSync } from 'tinyglobby';
import { describe, expect, it } from 'vitest';
import { collectRequestIdLoggerChildren } from './request-id-logger-source-scan';

describe('request-ID logger source scan', () => {
  it.each([
    'const log = logger.child({ requestId: randomUUID() });',
    'const log = logger.child({ requestId });',
    "const log = deps.logger.child({ 'requestId': id, route });",
    "const log = logger.child({ ['requestId']: id });",
    'const log = logger.child({ route, ...(id ? { requestId: id } : {}) });',
    'const log = getLogger().child({ requestId: id }, { level: "info" });',
    "const log = logger['child']({ requestId: id });",
    'const log = logger?.child({ requestId: id });',
    'const log = logger.child(({ requestId: id }) as Bindings);',
    'const log = logger.child({ route, ...(id && { requestId: id }) });',
    'const log = logger.child(flag ? { route } : { requestId: id });',
    'const logger = pino({ get base() { return { requestId: id }; } });',
    'logger.setBindings({ requestId: id });',
    'const logger = pino({ level, base: { requestId: id } });',
    'const logger = pino({ mixin: () => ({ requestId: currentId() }) });',
    'const logger = pino({ mixin() { return { requestId: currentId() }; } });',
    'const log = logger.child(<Bindings>{ requestId: id });',
    'const logger = pino({ get mixin() { return () => ({ requestId: id }); } });',
    'const log = logger.child((() => ({ requestId: id }))());',
    'const log = logger.child((audit(), { requestId: id }));',
    'const logger = deps.pino({ base: { requestId: id } });',
    'const log = logger.child({ requestId: id }!);',
    'const log = (logger.child)({ requestId: id });',
    'const log = logger.child!({ requestId: id });',
    'const logger = (pino as Factory)({ base: { requestId: id } });',
    'const logger = (0, pino)({ base: { requestId: id } });',
    'const logger = pino.default({ base: { requestId: id } });',
    'const logger = (pino.default ?? pino)({ base: { requestId: id } });',
    "const logger = pino['default']({ base: { requestId: id } });",
    'const logger = (flag ? pino! : pino).default({ base: { requestId: id } });',
  ])('reports a logger child that binds a request ID: %s', (contents) => {
    expect(
      collectRequestIdLoggerChildren([{ filePath: 'sample.ts', contents }]),
    ).toEqual(['sample.ts:1']);
  });

  // The bindings need not be written in the call: a constant or a function of
  // the same file is followed to the object it holds or returns.
  it.each([
    {
      shape: 'a constant',
      contents: `const context = { requestId: randomUUID() };


const log = logger.child(context);`,
    },
    {
      shape: 'a constant spread into the bindings',
      contents: `const context = { requestId: randomUUID() };


const log = logger.child({ route, ...context });`,
    },
    {
      shape: 'a function declaration',
      contents: `function createRequestContext() {
  return { requestId: randomUUID() };
}
const log = logger.child(createRequestContext());`,
    },
    {
      shape: 'an arrow function',
      contents: `const createRequestContext = () => ({ requestId: randomUUID() });


const log = logger.child(createRequestContext());`,
    },
    {
      shape: 'a constant naming another constant',
      contents: `const ids = { requestId: randomUUID() };
const context = ids;

const log = logger.child(context);`,
    },
    {
      shape: 'a mixin named elsewhere in the file',
      contents: `const withRequestId = () => ({ requestId: currentId() });


const logger = pino({ level, mixin: withRequestId });`,
    },
    {
      shape: 'a parenthesized arrow function',
      contents: `const mixin = (() => ({ requestId: currentId() }));


const logger = pino({ level, mixin });`,
    },
    {
      shape: 'a function typed with satisfies',
      contents: `const make = (() => ({ requestId: currentId() })) satisfies Mixin;


const log = logger.child(make());`,
    },
    {
      shape: 'a constant holding the pino options',
      contents: `const options = { level, base: { requestId: bootId } };


const logger = pino(options);`,
    },
    {
      shape: 'a function returning the pino options',
      contents: `function options() {
  return { level, base: { requestId: bootId } };
}
const logger = pino(options());`,
    },
    {
      shape: 'a choice between two sets of pino options',
      contents: `const withId = { base: { requestId: bootId } };
const plain = { level };

const logger = pino(verbose ? withId : plain);`,
    },
    {
      shape: 'a fallback to pino options',
      contents: `const defaults = { mixin: () => ({ requestId: currentId() }) };


const logger = pino(overrides ?? defaults);`,
    },
    {
      shape: 'a choice between two functions',
      contents: `const withId = () => ({ requestId: currentId() });
const make = flag ? withId : () => ({});

const log = logger.child(make());`,
    },
    {
      shape: 'a constant with a fallback',
      contents: `const context = { requestId: randomUUID() };


const log = logger.child(context || {});`,
    },
    {
      shape: 'a constant spread into the pino options',
      contents: `const shared = { mixin: () => ({ requestId: currentId() }) };


const logger = pino({ level, ...shared });`,
    },
    {
      shape: 'an awaited function',
      contents: `async function loadContext() {
  return { requestId: randomUUID() };
}
const log = logger.child(await loadContext());`,
    },
    {
      shape: 'a function chosen by a conditional',
      contents: `const withId = () => ({ requestId: currentId() });


const log = logger.child((flag ? withId : other)());`,
    },
    {
      shape: 'a key held by a constant',
      contents: `const KEY = 'requestId';


const log = logger.child({ route, [KEY]: id });`,
    },
    {
      shape: 'an option name held by a constant',
      contents: `const OPTION = 'base';
const fields = { requestId: bootId };

const logger = pino({ [OPTION]: fields });`,
    },
    {
      shape: 'a method name held by a constant',
      contents: `const METHOD = 'child';


const log = logger[METHOD]({ requestId: id });`,
    },
    {
      shape: 'pino imported under another name',
      contents: `import createLogger from 'pino';


const logger = createLogger({ base: { requestId: bootId } });`,
    },
    {
      shape: 'pino imported by its named export',
      contents: `import { pino as makeLogger } from 'pino';


const logger = makeLogger({ mixin: () => ({ requestId: currentId() }) });`,
    },
    {
      shape: 'pino imported as the default by name',
      contents: `import { default as createLogger } from 'pino';


const logger = createLogger({ base: { requestId: bootId } });`,
    },
    {
      shape: 'pino imported with import-equals',
      contents: `import createLogger = require('pino');


const logger = createLogger({ base: { requestId: bootId } });`,
    },
    {
      shape: 'the default of the pino namespace',
      contents: `import * as pinoModule from 'pino';


const logger = pinoModule.default({ base: { requestId: bootId } });`,
    },
    {
      shape: 'pino held by a constant',
      contents: `import pino from 'pino';
const createLogger = pino;

const logger = createLogger({ base: { requestId: bootId } });`,
    },
    {
      shape: 'pino held by a constant, and its default',
      contents: `import pino from 'pino';
const P = pino;

const logger = P.default({ base: { requestId: bootId } });`,
    },
    {
      shape: 'pino, when what is called may also be a binding method',
      contents: `import pino from 'pino';
const make = flag ? pino : logger.child;

const made = make({ base: { requestId: bootId } });`,
    },
    {
      shape: 'a binding method, when what is called may also be pino',
      contents: `import pino from 'pino';
const make = flag ? pino : logger.child;

const made = make({ requestId: randomUUID() });`,
    },
    {
      shape: 'pino, though a local elsewhere shares its name',
      contents: `import pino from 'pino';
function unrelated() { const pino = makeFake(); return pino; }

export const logger = pino({ base: { requestId: bootId } });`,
    },
    {
      shape: 'what a recursive call gives back, called',
      contents: `const make = () => ({ requestId: currentId() });
function get() { return again ? get()() : make; }

const log = logger.child(get());`,
    },
    {
      shape: 'a function met first as a value and then called',
      contents: `const getContext = () => ({ requestId: currentId() });


const log = logger.child(getContext || getContext());`,
    },
    {
      shape: 'a function called once and then twice',
      contents: `const make = () => () => ({ requestId: currentId() });


const log = logger.child(flag ? make() : make()());`,
    },
    {
      shape: 'a return inside a branch',
      contents: `function make() {
  if (flag) return { route };
  try { return { requestId: currentId() }; } finally { done(); } }
const log = logger.child(make());`,
    },
    {
      shape: 'the first of two declarations of a name',
      contents: `const context = { requestId: randomUUID() };
function other() { const context = { route }; return respond(context); }

const log = logger.child(context);`,
    },
    {
      shape: 'the second of two declarations of a name',
      contents: `function other() { const context = { route }; return respond(context); }
const context = { requestId: randomUUID() };

const log = logger.child(context);`,
    },
    {
      shape: 'a chained call, on the line of its method',
      contents: `const log = getLogger()
  .child({ route })
  .child({ job })
  .child({ requestId: randomUUID() });`,
    },
    {
      shape: 'a shorthand pino option',
      contents: `const base = { requestId: bootId };
const mixin = () => ({});

const logger = pino({ level, base, mixin });`,
    },
  ])('follows $shape of the same file to its request ID', ({ contents }) => {
    expect(
      collectRequestIdLoggerChildren([{ filePath: 'sample.ts', contents }]),
    ).toEqual(['sample.ts:4']);
  });

  it('accepts other child bindings, and a request ID that is not a logger binding', () => {
    expect(
      collectRequestIdLoggerChildren([
        {
          filePath: 'sample.ts',
          contents: `
      import createOther, { helper as renamed } from 'other';
      import required = require('other');
      import Alias = Namespace.Member;
      const twelfth = required({ base: { requestId: id } });
      const thirteenth = pino({ base: () => ({ requestId: id }) });
      const fourteenth = pino({ base() { return { requestId: id }; } });
      const fifteenth = pino({ mixin: { requestId: id } });
      const sixteenth = pino({ get mixin() { return { requestId: id }; } });
      const seventeenth = pino({ mixin() { return () => ({ requestId: id }); } });
      const eighteenth = pino({ requestId: id });
      const nineteenth = other.default({ base: { requestId: id } });
      logger.child(makeBindings).child({ base: { requestId: id } });
      const marked = { requestId: id, bindings: {} };
      logger.child(marked.bindings).child(marked ? { route } : {});
      function withInner() {
        const inner = function () { return { requestId: id }; };
        return { route, inner };
      }
      logger.child(withInner());
      import * as everything from 'pino';
      import { levels as pinoLevels } from 'pino';
      import 'pino';
      import { pino, type Logger } from 'pino';
      const ninth = createOther({ base: { requestId: id } });
      const tenth = pinoLevels({ base: { requestId: id } });
      const eleventh = pino({ get mixin() { return () => ({}); } });
      const ROUTE_KEY = 'route';
      logger.child({ [ROUTE_KEY]: id, [1 + 1]: id });
      logger[methodFromElsewhere]({ requestId: id });
      logger.child((audit(), { route }));
      const log = logger.child({ route: '/api/health' });
      const scoped = logger.child({ job, read: () => ({ requestId }) });
      const requestId = requestIdRef.current + 1;
      const result = { requestId, data };
      logger.error({ requestId: stripeError.requestId }, 'Stripe refused');
      tree.child(node);
      logger.child();
      logger.child({ stripe: { requestId: stripeError.requestId } });
      logger.child({ [key]: value, 1: 'one', route });
      const context = { route, job };
      const self = self;
      logger.child(context).child(self).child(bindingsFromElsewhere());
      function scope(bindings: Bindings) { return logger.child(bindings); }
      const base = pino({ level, base: { service: 'web' }, mixin: () => ({}) });
      const other = pino({ ...options, level, set base(value) {} });
      const plain = { level, base: { service: 'web' } };
      const third = pino(plain);
      const circular = circular;
      const fifth = pino(circular);
      const sixth = pino({ [optionName]: { requestId: id } });
      const fourth = pino(optionsFromElsewhere());
      const holder = { bindings: { requestId: id } };
      logger.child(holder.bindings);
      const flags = { requestId: 'id' };
      logger.child({ ...(flags !== null && { route: '/api/health' }) });
      logger.child(flags && { route }).child(flags === other ? {} : { job });
      const seventh = pino(flags.verbose > 1 && { level });
      logger.child(flags !== null);
      const left = { ...right };
      const right = { ...left };
      logger.child(left);
      const eighth = pino(left);
      const loop = () => loop();
      declare function declared(): Bindings;
      function outer() {
        const inner = () => ({ requestId: 1 });
        return { route, inner };
      }
      logger.child(loop()).child(declared()).child(outer());
    `,
        },
      ]),
    ).toEqual([]);
  });

  // Forty levels of a name used twice are 2^40 paths, so this ends only if
  // each name is read once, with or without a cycle beneath them.
  it.each([
    'const a0 = { requestId: randomUUID() };',
    'var a0 = flag ? { requestId: randomUUID() } : a0;',
  ])('reads a name that many branches share once: %s', (base) => {
    const aliases = Array.from(
      { length: 40 },
      (_, index) => `const a${index + 1} = a${index} || a${index};`,
    );
    const contents = [base, ...aliases, 'const log = logger.child(a40);'].join(
      '\n',
    );

    expect(
      collectRequestIdLoggerChildren([{ filePath: 'sample.ts', contents }]),
    ).toEqual(['sample.ts:42']);
  });

  it('gives each call its own answer when two names refer to each other', () => {
    expect(
      collectRequestIdLoggerChildren([
        {
          filePath: 'sample.ts',
          contents: `const first = flag ? second : { requestId: id };
const second = flag ? first : { route };
logger.child(first);
logger.child(second);`,
        },
      ]),
    ).toEqual(['sample.ts:3', 'sample.ts:4']);
  });

  it('reports a call inside another, each where its callee ends', () => {
    expect(
      collectRequestIdLoggerChildren([
        {
          filePath: 'sample.ts',
          contents: `const logger = pino({
  base: { requestId: bootId },
  stream: tee(
    audit.child({
      requestId: bootId,
    }),
  ),
});`,
        },
      ]),
    ).toEqual(['sample.ts:1', 'sample.ts:4']);
  });

  it('reads a TSX file as TSX', () => {
    expect(
      collectRequestIdLoggerChildren([
        {
          filePath: 'sample.tsx',
          contents: `const note = <pre>logger.child({ requestId: id })</pre>;
const log = logger.child({ requestId: id });`,
        },
      ]),
    ).toEqual(['sample.tsx:2']);
  });

  it('keeps server code free of app-made request IDs on loggers', () => {
    const files = globSync(
      [
        'app/**/*.{ts,tsx}',
        'lib/**/*.{ts,tsx}',
        'src/**/*.{ts,tsx}',
        // Root files that run in the app; root tooling and test setup do not.
        'proxy.ts',
        'instrumentation*.ts',
        'sentry.*.config.ts',
      ],
      {
        expandDirectories: false,
        ignore: [
          '**/*.test.*',
          '**/*.spec.*',
          '**/*.fixtures.*',
          '**/*.probes.*',
          '**/*test-helpers*',
          '**/test-helpers/**',
        ],
      },
    );

    expect(files).toContain('lib/logger.ts');
    expect(
      collectRequestIdLoggerChildren(
        files.map((filePath) => ({
          filePath,
          contents: readFileSync(filePath, 'utf8'),
        })),
      ),
    ).toEqual([]);
  });
});
