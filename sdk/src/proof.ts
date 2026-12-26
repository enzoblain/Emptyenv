import { xdr } from '@stellar/stellar-sdk';
import type { AuthorizedCallDetails } from './call-hash.ts';
import { EmptyenvError } from './errors.ts';
import { toHex } from './hex.ts';
import type { TokenSource } from './token-source.ts';

/**
 * Turns a call hash into the `signature` that the account contract checks.
 * This is the only thing the rest of the SDK knows about the mechanism.
 *
 * `call` is what the hash covers. Show a person this, and nothing else.
 */
export type Prover = (callHash: Uint8Array, call: AuthorizedCallDetails) => Promise<xdr.ScVal>;

/** Marks a `signature` that holds a server's token, and not an owner's approval. */
export const SERVER_PROOF = 'Server';

/** Longest token the contract accepts, in bytes. */
const MAX_TOKEN_LENGTH = 4096;

/**
 * The server's proof: an identity token whose audience is the call hash.
 *
 * Everything specific to tokens is here and in `token-source.ts`. Another
 * mechanism, such as a signature by a managed key, is another `Prover`.
 */
export function tokenProver(source: TokenSource): Prover {
  return async (callHash) => {
    let token: unknown;
    try {
      token = await source.getToken(toHex(callHash));
    } catch (error) {
      if (error instanceof EmptyenvError) throw error;
      // A custom source may have put the token in its error.
      throw new EmptyenvError('token', 'The token source failed.', { retry: 'new' });
    }
    if (typeof token !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
      throw new EmptyenvError('token', 'The token source did not return a compact JWT.', {
        retry: 'new',
      });
    }
    if (token.length > MAX_TOKEN_LENGTH) {
      throw new EmptyenvError(
        'token',
        `The identity token is ${token.length} bytes long; the account accepts ${MAX_TOKEN_LENGTH} at most.`,
        { retry: 'new' },
      );
    }
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol(SERVER_PROOF),
      xdr.ScVal.scvBytes(new TextEncoder().encode(token)),
    ]);
  };
}
