/** The contract's side of an Emptyenv account, for every testnet in memory: this one and that of `scripts/test/`. */
import { Address, buildAuthorizationEntryPreimage, hash, nativeToScVal, Networks, scValToNative, xdr } from '@stellar/stellar-sdk';
import { callHash, readCall } from 'emptyenv';
import type { Assertion } from '../src/owner.ts';
import { address, bool, bytes, i128, struct } from '../src/scval.ts';

export const bytesOf = (value: unknown) => (value instanceof Uint8Array ? value : (value as { toBytes(): Uint8Array }).toBytes());

/** What `rules` answers. */
export const rulesValue = (rules: { owner: Uint8Array; token: string; dailyCap: bigint; paused: boolean; spentToday: bigint }) =>
  struct({
    owner: bytes(rules.owner),
    token: address(rules.token),
    daily_cap: i128(rules.dailyCap),
    paused: bool(rules.paused),
    spent_today: i128(rules.spentToday),
  });

/** What `signing_key` answers for the key, or for none. */
export const signingKeyValue = (modulus: Uint8Array | undefined, activeAt = 0) =>
  modulus ? struct({ active_at: nativeToScVal(activeAt, { type: 'u64' }), modulus: bytes(modulus) }) : xdr.ScVal.scvVoid();

/** The authorization that a simulation asks the account to sign. */
export function unsignedEntry(account: string, nonce: bigint, call: xdr.InvokeContractArgs): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: new Address(account).toScAddress(),
        nonce,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
      subInvocations: [],
    }),
  });
}

/** A signed authorization, as `__check_auth` receives it. */
export interface Signed {
  /** Kind of proof: `Server`, `Owner`, or anything else that was sent. */
  kind: unknown;
  proof: any;
  /** Hash of the call that the proof must be about. */
  wanted: Uint8Array;
  /** Ledger key that exists once the authorization was used. */
  nonceKey: string;
}

/** @returns undefined if the entry is not signed in the way the SDK does it */
export function readSigned(entry: xdr.SorobanAuthorizationEntry, account: string): Signed | undefined {
  const { credentials } = entry;
  if (credentials.type !== 'sorobanCredentialsAddressV2') return undefined;
  const { nonce, signature, signatureExpirationLedger } = credentials.value;
  const preimage = buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, Networks.TESTNET);
  const [kind, proof] = [scValToNative(signature)].flat();
  return {
    kind,
    proof,
    wanted: callHash(readCall(preimage, hash(preimage.toXdr()), account)),
    nonceKey: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })).toXdr('base64'),
  };
}

/** Reads an `Owner` proof, and whether it was made for the call that it comes with. */
export function readApproval({ proof, wanted }: Signed): { assertion: Assertion; forThisCall: boolean } {
  const assertion = { authenticatorData: proof.authenticator_data, clientData: proof.client_data, signature: proof.signature };
  const { challenge } = JSON.parse(Buffer.from(assertion.clientData).toString());
  return { assertion, forThisCall: challenge === Buffer.from(wanted).toString('base64url') };
}
