import type { Problem } from '../types.ts';
import { count, type Limited } from './limits.ts';
import { toProblem, Trouble } from './problem.ts';

/** Less than `maxDuration` of the routes, so that a slow testnet still gets an answer. */
const DEADLINE_MS = 50_000;
const LONGEST_BODY = 20_000;

/**
 * Answers a request with JSON: the result of `work`, or a {@link Problem}. An
 * unknown error is reduced to a safe sentence, and only its kind is logged,
 * because its message can hold a token.
 */
export async function respond<T>(work: () => Promise<T>, deadline = DEADLINE_MS): Promise<Response> {
  let timer: NodeJS.Timeout | undefined;
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Trouble('slow', 'Stellar testnet is slow and has not confirmed this yet. Try again in a moment.')),
        deadline,
      );
    });
    return Response.json(await Promise.race([work(), tooLate]), { headers });
  } catch (error) {
    const problem: Problem = toProblem(error);
    console.error(`Request not done: ${problem.code} (${error instanceof Error ? error.name : 'unknown'})`);
    return Response.json({ problem }, { status: problem.code === 'limit' ? 429 : 503, headers });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks that a request comes from this site's page and counts it.
 *
 * @throws {Trouble}
 */
export function admit(request: Request, what: Limited): void {
  // Browsers always send this header, and pages cannot change it.
  const from = request.headers.get('sec-fetch-site');
  if (from !== null && from !== 'same-origin') throw new Trouble('wrong-place', 'Open the site itself to do this.');
  // Vercel overwrites this header: a visitor cannot choose it there.
  count(what, request.headers.get('x-real-ip') ?? 'unknown');
}

/** Reads the sealed payment, the only thing a request can carry. */
export async function sealedPayment(request: Request): Promise<string> {
  const text = await request.text();
  if (!/^[\w-]+$/.test(text) || text.length > LONGEST_BODY) throw new Trouble('unclear', 'This is not a payment of this site. Start a new one.');
  return text;
}
