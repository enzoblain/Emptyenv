import { type AuthorizedCall, EmptyenvError, type Receipt } from 'emptyenv';
import { type Outcome, refused } from '../../cli/shared/ledger.ts';

/**
 * Makes a call that can safely be asked for again. The authorization is kept
 * before it is sent, and replaced only once the SDK knows that it never can be
 * used: an attempt never makes a second call.
 *
 * @param authorize - signs the call without sending it
 */
export function submitOnce(authorize: () => Promise<AuthorizedCall>): () => Promise<Outcome> {
  let call: AuthorizedCall | undefined;
  return async () => {
    call ??= await authorize();
    let receipt: Receipt;
    try {
      receipt = await call.submit();
    } catch (error) {
      if (error instanceof EmptyenvError) {
        if (error.refusal) return { ...refused(error.refusal.code), hash: error.hash };
        if (error.kind === 'expired' && error.retry === 'new') call = undefined;
      }
      throw error;
    }
    if (receipt.hash) return { result: 'accepted', hash: receipt.hash };
    // Made, but not known by which transaction. The next attempt only looks.
    throw new Error('the call was made, but its transaction is not visible yet');
  };
}
