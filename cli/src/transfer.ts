/** Moves money in and out of an account, never twice for one request. */
import { type Keypair, Operation } from '@stellar/stellar-sdk';
import { AuthorizedCall, EmptyenvError, type Receipt } from 'emptyenv';
import { contractLink, transactionLink } from './explorer.ts';
import { CliError } from './failure.ts';
import { follow, isServerStuck, type Network, RejectedError, StuckServerError, submit } from './network.ts';
import type { Owner } from './owner.ts';
import { ownerActions, runOwnerAction } from './owner-action.ts';
import { address, i128 } from './scval.ts';
import type { PendingTransfer, Store } from './store.ts';

/**
 * Sends tokens from the fee key to an account, never twice for one request: see
 * {@link transferOnce}.
 *
 * @returns the transaction that made the transfer
 * @throws {CliError} if it fails, or if its result is still unknown
 */
export function fundAccount(
  network: Network,
  store: Store,
  from: Keypair,
  account: string,
  token: string,
  amount: bigint,
): Promise<Receipt> {
  const what = `fund ${account} with ${amount} units of ${token}`;
  return transferOnce(network, store, from, what, () =>
    submit(
      network,
      from,
      Operation.invokeContractFunction({
        contract: token,
        function: 'transfer',
        args: [address(from.publicKey()), address(account), i128(amount)],
      }),
      {
        contract: 'token',
        onSend: (sent) => store.savePending({ what, link: transactionLink(sent.hash), ...sent }),
      },
    ),
  );
}

/** A withdrawal, and the owner who approves it. */
export interface Withdrawal {
  account: string;
  owner: Owner;
  token: string;
  to: string;
  amount: bigint;
  /** Of the token, to show the amount to the owner. */
  decimals: number;
}

/**
 * Has the owner take money out of the account, never twice for one request: see
 * {@link transferOnce}.
 *
 * @throws {CliError | EmptyenvError} if it fails, or if its result is still unknown
 */
export function withdraw(
  network: Network,
  store: Store,
  feeKey: Keypair,
  { account, owner, token, to, amount, decimals }: Withdrawal,
): Promise<Receipt> {
  const what = `withdraw ${amount} units of ${token} from ${account} to ${to}`;
  const action = ownerActions.withdraw(account, token, to, amount);
  return transferOnce(network, store, feeKey, what, () =>
    runOwnerAction({ network, feeKey, account, owner, action, decimals }, (call) =>
      store.savePending({ what, link: contractLink(account), approval: call.save() }),
    ),
  );
}

/**
 * Makes a transfer that `send` records in the store before it leaves. An
 * earlier transfer without a known result is followed first; if it was made and
 * is the same one, nothing is sent.
 *
 * @param what - the transfer in words, which tell whether two are the same
 */
async function transferOnce(
  network: Network,
  store: Store,
  feeKey: Keypair,
  what: string,
  send: () => Promise<Receipt>,
): Promise<Receipt> {
  const pending = store.pending();
  if (pending) {
    console.error(`An earlier transfer had no known result: ${pending.what}. Looking for it, about five minutes at most.`);
    const made = await followPending(network, store, feeKey, pending);
    console.error(made ? 'It was made.' : 'It was not made and never will be.');
    if (made && pending.what === what) {
      console.error('Nothing was sent again. To send more, run the command once more.');
      return made;
    }
  }
  return forgetOnceKnown(store, send);
}

/**
 * Waits for the result of the transfer that an earlier command recorded.
 *
 * @returns undefined if it moved nothing and never will
 * @throws {CliError} if its result is still unknown
 */
async function followPending(
  network: Network,
  store: Store,
  feeKey: Keypair,
  pending: PendingTransfer,
): Promise<Receipt | undefined> {
  try {
    return await forgetOnceKnown(store, async () => {
      if ('approval' in pending) {
        return AuthorizedCall.restore(pending.approval, { ...network, feeKey }).settle();
      }
      return (await follow(network.server, pending)) && { hash: pending.hash };
    });
  } catch (error) {
    // It failed, so it moved nothing.
    if (error instanceof RejectedError) return undefined;
    throw error;
  }
}

/**
 * Runs `work`, then forgets the pending transfer if its result is known, and
 * only then.
 *
 * @throws {CliError} that says how to go on, if the result is still unknown
 */
async function forgetOnceKnown<T>(store: Store, work: () => Promise<T>): Promise<T> {
  try {
    const result = await work();
    store.clearPending();
    return result;
  } catch (error) {
    if (error instanceof RejectedError || (error instanceof EmptyenvError && error.kind !== 'uncertain')) {
      store.clearPending();
    }
    const pending = store.pending();
    if (!pending) throw error;
    const Unknown = isServerStuck(error) ? StuckServerError : CliError;
    throw new Unknown(
      `${error instanceof Error ? error.message : 'Unknown error.'}
The next fund or withdraw looks for this transfer first, so running the command again does not repeat it.
If its result stays unknown, look for it at ${pending.link} (${pending.what}). Then delete ${store.pendingFile} and run the command again only if the transfer is missing there.`,
    );
  }
}
