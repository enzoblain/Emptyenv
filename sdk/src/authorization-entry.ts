/** Reads a Soroban authorization entry, and compares it with the requested call. */
import { Address, xdr } from '@stellar/stellar-sdk';
import { SERVER_PROOF } from './proof.ts';

/** The one call that was asked for. Never taken from the RPC server's answers. */
export interface RequestedCall {
  contract: string;
  functionName: string;
  args: xdr.ScVal[];
}

/** A call and the signed entry that lets it be made once. */
export interface Authorization {
  request: RequestedCall;
  /** Contains the token or signature. */
  entry: xdr.SorobanAuthorizationEntry;
  /** Ledger before which the authorization did not exist. */
  createdAt: number | undefined;
}

/** Whether `entry` authorizes the requested call, byte for byte, and nothing else. */
export function isExactly(entry: xdr.SorobanAuthorizationEntry, request: RequestedCall): boolean {
  const requested = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(request.contract).toScAddress(),
        functionName: request.functionName,
        args: request.args,
      }),
    ),
    subInvocations: [],
  });
  return entry.rootInvocation.toXdr('base64') === requested.toXdr('base64');
}

/** Whether `address`, and not the transaction's source, must sign `entry`. */
export function isFor(entry: xdr.SorobanAuthorizationEntry, address: string): boolean {
  return entry.credentials.type !== 'sorobanCredentialsSourceAccount' && addressOf(entry) === address;
}

/** The address that signs `entry`. */
export function addressOf(entry: xdr.SorobanAuthorizationEntry): string {
  return Address.fromScAddress(credentialsOf(entry).address).toString();
}

/** @throws {TypeError} if the entry has no credentials of its own */
export function credentialsOf(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials {
  const { credentials } = entry;
  switch (credentials.type) {
    case 'sorobanCredentialsAddress':
    case 'sorobanCredentialsAddressV2':
      return credentials.value;
    default:
      throw new TypeError(`unsupported credentials: ${credentials.type}`);
  }
}

/** Whether the account was given a server's token, and not an owner's approval. */
export function usesToken(entry: xdr.SorobanAuthorizationEntry): boolean {
  const { signature } = credentialsOf(entry);
  const kind = signature.type === 'scvVec' ? signature.vec?.[0] : undefined;
  return kind?.type === 'scvSymbol' && kind.value === SERVER_PROOF;
}

/**
 * The token that `entry` holds. Anyone can read it once the payment is on the
 * ledger; before that, never log it: it still allows that payment.
 *
 * @returns undefined if the entry holds no token
 * @throws {TypeError} if the entry has no credentials of its own
 */
export function tokenOf(entry: xdr.SorobanAuthorizationEntry): string | undefined {
  const { signature } = credentialsOf(entry);
  const token = usesToken(entry) && signature.type === 'scvVec' ? signature.vec?.[1] : undefined;
  return token?.type === 'scvBytes' ? new TextDecoder().decode(token.bytes.toBytes()) : undefined;
}

/** When a token expires, in Unix seconds. Undefined if it cannot be read. */
export function expiryOf(token: string): number | undefined {
  try {
    const claims = token.split('.')[1] ?? '';
    const { exp } = JSON.parse(atob(claims.replaceAll('-', '+').replaceAll('_', '/'))) as { exp?: unknown };
    return typeof exp === 'number' ? exp : undefined;
  } catch {
    return undefined;
  }
}
