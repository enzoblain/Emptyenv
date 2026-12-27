/**
 * Proofs that an account must refuse, and the token of a public payment. They
 * are not in the SDK: no application should be able to build one by accident.
 */
import { type Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { type Prover, tokenOf } from 'emptyenv';

/** The server's proof with an empty token: what a server without Vercel can say. */
export const noToken: Prover = async () =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Server'), xdr.ScVal.scvBytes(new Uint8Array())]);

/**
 * A signature by a Stellar key, in the form an ordinary account expects. An
 * Emptyenv account has no such proof, so it never gets to check the signature.
 */
export function signedBy(key: Keypair): Prover {
  return async (callHash) =>
    nativeToScVal([
      nativeToScVal(
        { public_key: key.rawPublicKey(), signature: key.sign(callHash) },
        { type: { public_key: ['symbol', 'bytes'], signature: ['symbol', 'bytes'] } },
      ),
    ]);
}

/**
 * Reads the token out of a server's proof, as anyone can on the public ledger.
 *
 * @throws {TypeError} if the entry holds none
 */
export function tokenIn(entry: xdr.SorobanAuthorizationEntry): string {
  const token = tokenOf(entry);
  if (token === undefined) throw new TypeError('the entry holds no token');
  return token;
}
