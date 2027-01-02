import { afterEach, describe, expect, it, vi } from 'vitest';
import { runReportedAsyncAction } from './reported-async-action';

describe('shared/reported-async-action', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves after the action has ended', async () => {
    let ended = false;

    await runReportedAsyncAction({
      run: async () => {
        await Promise.resolve();
        ended = true;
      },
    });

    expect(ended).toBe(true);
  });

  it('resolves even when the action throws', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const promise = runReportedAsyncAction({
      run: async () => {
        throw new Error('boom');
      },
    });

    await expect(promise).resolves.toBeUndefined();

    expect(consoleSpy).toHaveBeenCalledWith(
      'runReportedAsyncAction: unhandled error in run()',
      { name: 'Error' },
    );
  });

  it('invokes onUnhandledError when run() throws and still resolves', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('boom');
    const onUnhandledError = vi.fn();

    const promise = runReportedAsyncAction({
      run: async () => {
        throw error;
      },
      onUnhandledError,
    });

    await expect(promise).resolves.toBeUndefined();

    expect(onUnhandledError).toHaveBeenCalledWith(error);
    expect(consoleSpy).toHaveBeenCalledWith(
      'runReportedAsyncAction: unhandled error in run()',
      { name: 'Error' },
    );
  });

  it('still logs the original error and resolves when onUnhandledError throws', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('boom');
    const onUnhandledError = vi.fn(() => {
      throw new Error('reporter failed');
    });

    const promise = runReportedAsyncAction({
      run: async () => {
        throw error;
      },
      onUnhandledError,
    });

    await expect(promise).resolves.toBeUndefined();

    expect(onUnhandledError).toHaveBeenCalledWith(error);
    expect(consoleSpy).toHaveBeenCalledWith(
      'runReportedAsyncAction: unhandled error in run()',
      { name: 'Error' },
    );
  });

  it('waits for an async onUnhandledError before resolving', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('boom');
    const reporter = (() => {
      let resolveReporter: (() => void) | undefined;
      const promise = new Promise<void>((resolve) => {
        resolveReporter = resolve;
      });

      if (!resolveReporter) {
        throw new Error('Expected async reporter resolver to be assigned');
      }

      return {
        promise,
        resolve: resolveReporter,
      };
    })();
    let resolved = false;

    const promise = runReportedAsyncAction({
      run: async () => {
        throw error;
      },
      onUnhandledError: async (receivedError) => {
        expect(receivedError).toBe(error);
        await reporter.promise;
      },
    }).then(() => {
      resolved = true;
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(resolved).toBe(false);

    reporter.resolve();
    await expect(promise).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(
      'runReportedAsyncAction: unhandled error in run()',
      { name: 'Error' },
    );
  });

  it('still logs the original error and resolves when async onUnhandledError rejects', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('boom');
    const onUnhandledError = vi.fn(async () => {
      throw new Error('reporter failed');
    });

    const promise = runReportedAsyncAction({
      run: async () => {
        throw error;
      },
      onUnhandledError,
    });

    await expect(promise).resolves.toBeUndefined();

    expect(onUnhandledError).toHaveBeenCalledWith(error);
    expect(consoleSpy).toHaveBeenCalledWith(
      'runReportedAsyncAction: unhandled error in run()',
      { name: 'Error' },
    );
  });
});
