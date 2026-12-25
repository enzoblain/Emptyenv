import type { SigningCallback } from '@stellar/stellar-sdk';
import { StrKey } from '@stellar/stellar-sdk';
import { callHash, readCall } from './call-hash.ts';
import { tokenProver, type Prover } from './proof.ts';
import { vercelTokenSource, type TokenSource } from './token-source.ts';

/**
 * Signs authorization entries for an Emptyenv account.
 *
 * It is a stellar-sdk `SigningCallback`: pass it to `authorizeEntry` where a
 * `Keypair` would go. `publicKey()` returns the account's address, as it would
 * on a `Keypair`.
 */
export interface AccountSigner extends SigningCallback {
  publicKey(): string;
}

export interface VercelSignerOptions {
  /** Address of the Emptyenv account (`C...`). */
  account: string;
  /** Where tokens come from. Vercel by default. */
  tokenSource?: TokenSource;
}

/**
 * Lets a Vercel function pay from an Emptyenv account. Replaces
 * `Keypair.fromSecret(...)`.
 *
 * It holds no key to the money. The server still needs a small fee key to
 * submit transactions, which has no right over the account.
 *
 * @throws {TypeError} if `account` is not a contract address
 */
export function vercelSigner({
  account,
  tokenSource = vercelTokenSource(),
}: VercelSignerOptions): AccountSigner {
  return accountSigner(account, tokenProver(tokenSource));
}

/**
 * Builds a signer from any proof the account accepts, for example the owner's
 * passkey.
 *
 * @throws {TypeError} if `account` is not a contract address
 */
export function accountSigner(account: string, prove: Prover): AccountSigner {
  if (!StrKey.isValidContract(account)) {
    throw new TypeError('account must be the address of an Emptyenv account (C...)');
  }
  const sign: SigningCallback = async (preimage, payload) => {
    const call = readCall(preimage, payload, account);
    return { signatureScVal: await prove(callHash(call), call), address: account };
  };
  return Object.assign(sign, { publicKey: () => account });
}
