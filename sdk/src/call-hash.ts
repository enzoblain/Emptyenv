import { Address, hash, xdr } from '@stellar/stellar-sdk';

const DOMAIN = new TextEncoder().encode('emptyenv:call:v1');

/** One contract call that an Emptyenv account is asked to authorize. */
export interface AuthorizedCallDetails {
  /** SHA-256 of the network passphrase. */
  networkId: Uint8Array;
  /** The host's own hash over the nonce, the expiration and the call. */
  signaturePayload: Uint8Array;
  /** The Emptyenv account (`C...`). */
  account: string;
  /** The called contract (`C...`). */
  contract: string;
  functionName: string;
  args: xdr.ScVal[];
}

/**
 * Computes the call hash defined in `docs/api.md`: the audience of a server
 * token and the challenge of an owner's passkey.
 */
export function callHash(call: AuthorizedCallDetails): Uint8Array {
  return hash(callHashPreimage(call));
}

/** The bytes hashed by {@link callHash}. */
export function callHashPreimage(call: AuthorizedCallDetails): Uint8Array {
  const parts = [
    DOMAIN,
    call.networkId,
    call.signaturePayload,
    new Address(call.account).toScVal().toXdr(),
    new Address(call.contract).toScVal().toXdr(),
    xdr.ScVal.scvSymbol(call.functionName).toXdr(),
    xdr.ScVal.scvVec(call.args).toXdr(),
  ];
  const preimage = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    preimage.set(part, offset);
    offset += part.length;
  }
  return preimage;
}

/**
 * Reads the call out of what stellar-sdk gives a signing callback.
 *
 * @param preimage - the authorization envelope of the entry to sign
 * @param signaturePayload - its SHA-256
 * @param account - the Emptyenv account that signs
 * @throws {TypeError} if the entry is not for exactly one contract call, which
 *   the account always refuses
 */
export function readCall(
  preimage: xdr.HashIdPreimage,
  signaturePayload: Uint8Array,
  account: string,
): AuthorizedCallDetails {
  if (
    preimage.type !== 'envelopeTypeSorobanAuthorization' &&
    preimage.type !== 'envelopeTypeSorobanAuthorizationWithAddress'
  ) {
    throw new TypeError('not a Soroban authorization');
  }
  const { networkId, invocation } = preimage.value;
  const called = invocation.function;
  if (
    called.type !== 'sorobanAuthorizedFunctionTypeContractFn' ||
    invocation.subInvocations.length > 0
  ) {
    throw new TypeError('an Emptyenv account only authorizes one contract call at a time');
  }
  return {
    networkId: networkId.toBytes(),
    signaturePayload,
    account,
    contract: Address.fromScAddress(called.contractFn.contractAddress).toString(),
    functionName: called.contractFn.functionName.toString(),
    args: called.contractFn.args,
  };
}
