import type { rpc, Transaction } from '@stellar/stellar-sdk';
import { follow, type Pending, pendingOf, RejectedError } from '../../cli/src/network.ts';

/**
 * Sends a transaction whose result can be asked for again: while it may still
 * be included it is followed, never sent a second time.
 *
 * `submit` of the command also sends one, but differs on purpose. Nobody repeats
 * it, so a lost answer is followed at once; here the repetition does that, after
 * the outage was announced.
 *
 * @param build - makes and signs the transaction; called again only once the
 *   earlier one can have no effect
 * @param made - what to answer once it is on the ledger
 * @param failed - what to answer if it failed there
 * @param sent - transaction of an earlier run without a known result
 * @param remember - receives the transaction before it is sent
 * @returns a function to repeat until it answers
 */
export function sendOnce<T>(
  server: rpc.Server,
  build: () => Promise<Transaction>,
  made: (hash: string) => T,
  failed: (hash: string, error: RejectedError) => T | Promise<T>,
  sent?: Pending,
  remember: (pending: Pending) => void = () => {},
): () => Promise<T> {
  let pending = sent;
  return async () => {
    if (!pending) {
      const transaction = await build();
      pending = pendingOf(transaction);
      remember(pending);
      // If this throws, the transaction may have arrived: the next attempt looks.
      const { status } = await server.sendTransaction(transaction);
      if (status === 'ERROR' || status === 'TRY_AGAIN_LATER') {
        pending = undefined;
        throw new Error(`the network did not take the transaction (${status})`);
      }
    }
    const { hash } = pending;
    try {
      if (await follow(server, pending)) return made(hash);
    } catch (error) {
      if (error instanceof RejectedError) return failed(hash, error);
      throw error;
    }
    pending = undefined;
    throw new Error('the transaction was not included in time');
  };
}
