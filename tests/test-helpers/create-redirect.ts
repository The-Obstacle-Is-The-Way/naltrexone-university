class Redirected extends Error {}

/** Stands in for Next's `redirect`. It throws too, so nothing runs after it. */
export function createRedirect() {
  const openedPages: string[] = [];
  return {
    openedPages,
    redirectFn: (url: string): never => {
      openedPages.push(url);
      throw new Redirected(url);
    },
  };
}

/** Ends a form's action where it redirects, as Next does. */
export async function untilRedirect<T>(
  action: Promise<T>,
): Promise<T | undefined> {
  try {
    return await action;
  } catch (error) {
    if (error instanceof Redirected) return undefined;
    throw error;
  }
}
