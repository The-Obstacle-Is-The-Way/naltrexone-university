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
  ])('reports a logger child that binds a request ID: %s', (contents) => {
    expect(
      collectRequestIdLoggerChildren([{ filePath: 'sample.ts', contents }]),
    ).toEqual(['sample.ts:1']);
  });

  it('accepts other child bindings, and a request ID that is not a logger binding', () => {
    expect(
      collectRequestIdLoggerChildren([
        {
          filePath: 'sample.ts',
          contents: `
      const log = logger.child({ route: '/api/health' });
      const scoped = logger.child({ job, read: () => ({ requestId }) });
      const requestId = requestIdRef.current + 1;
      const result = { requestId, data };
      logger.error({ requestId: stripeError.requestId }, 'Stripe refused');
      tree.child(node);
    `,
        },
      ]),
    ).toEqual([]);
  });

  it('keeps server code free of app-made request IDs on loggers', () => {
    const files = globSync(
      [
        'app/**/*.{ts,tsx}',
        'lib/**/*.{ts,tsx}',
        'src/**/*.{ts,tsx}',
        'proxy.ts',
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
