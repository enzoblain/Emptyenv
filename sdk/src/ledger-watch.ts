/**
 * How long the latest ledger may stay the same. A network that works closes one
 * every few seconds, and a transaction expires after one minute: a wait ends
 * here only if its server is stuck, never because a payment is slow. Four
 * minutes also leave time to answer within the five that Vercel gives a function.
 */
const STUCK_MS = 4 * 60_000;

/**
 * Notices a server that still answers, but no longer follows the network. For
 * code that waits for a transaction of its own: make one for the whole wait, and
 * ask it after each answer that is not final.
 */
export class LedgerWatch {
  #latest = -Infinity;
  // Elapsed time: a clock that is corrected meanwhile changes nothing.
  #since = performance.now();

  /**
   * @param latest - number or close time of the latest ledger, always the same one
   * @returns whether it has been the same for too long
   */
  isStuck(latest: number): boolean {
    if (latest > this.#latest) {
      this.#latest = latest;
      this.#since = performance.now();
    }
    return performance.now() - this.#since >= STUCK_MS;
  }
}
