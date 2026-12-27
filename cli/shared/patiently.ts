import { isServerStuck } from '../src/network.ts';

const ATTEMPTS = 6;
const PAUSE_MS = 3_000;
const STILL_WAITING_MS = 20_000;

/** Testnet did not answer, as opposed to answering something unexpected. */
export class NoAnswer extends Error {}

/**
 * Repeats `work` while testnet is slow or unreachable, and says so. `work` must
 * be harmless to repeat.
 *
 * @throws {NoAnswer} after the last attempt, or at once if the server is stuck
 */
export async function patiently<T>(what: string, work: () => Promise<T>, say: (line: string) => void): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const reminder = setInterval(() => say(`... still waiting for testnet: ${what}`), STILL_WAITING_MS);
    try {
      return await work();
    } catch (error) {
      // The message only: a network error carries its whole request.
      const message = error instanceof Error ? error.message : 'no reason given';
      // The next attempt would wait four minutes too. The duration alone does not
      // tell: a computer that slept is not a server that is stuck.
      if (attempt === ATTEMPTS || isServerStuck(error)) throw new NoAnswer(`Testnet did not complete this step: ${what}. Last answer: ${message}`);
      say(`... testnet problem while trying to ${what}: ${message}`);
      say(`    trying again (${attempt + 1} of ${ATTEMPTS})`);
    } finally {
      clearInterval(reminder);
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS * attempt));
  }
}
