import type { Problem } from '../lib/types.ts';

/** A little more than the server's own limit. */
const TIMEOUT_MS = 65_000;

export type Answer<T> = { value: T } | { problem: Problem };

/** Asks this site's server. A failure of any kind becomes a {@link Problem}. */
export async function ask<T>(path: string, { method = 'GET', body }: { method?: 'GET' | 'POST'; body?: string } = {}): Promise<Answer<T>> {
  let response: Response;
  try {
    response = await fetch(path, { method, signal: AbortSignal.timeout(TIMEOUT_MS), ...(body !== undefined && { body }) });
  } catch {
    return { problem: { code: 'slow', message: 'This site could not be reached. Check the connection, then try again.' } };
  }
  try {
    const answer = (await response.json()) as T & { problem?: Problem };
    if (answer.problem) return { problem: answer.problem };
    if (response.ok) return { value: answer };
  } catch {
    // The host answered in place of the site, for example after a timeout.
  }
  return { problem: { code: 'slow', message: 'The server did not finish in time. Try again in a moment.' } };
}
