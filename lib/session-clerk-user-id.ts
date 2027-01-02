/**
 * DEBT-503 item 1: the Clerk user ID of the session the middleware verified.
 * auth() reads it from the request, with no Backend API call. Our own code
 * reaches Clerk's Backend API only through the container's getClerkUserById.
 */
export async function getSessionClerkUserId(): Promise<string | null> {
  if (process.env.NEXT_PUBLIC_SKIP_CLERK === 'true') return null;
  const { auth } = await import('@clerk/nextjs/server');
  return (await auth()).userId ?? null;
}
