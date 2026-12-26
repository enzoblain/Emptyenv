/**
 * Whether an authorization was already used, according to the ledger. This is
 * what makes another attempt safe.
 */
import { buildAuthorizationEntryPreimage, hash, rpc, xdr } from '@stellar/stellar-sdk';
import { addressOf, type Authorization, credentialsOf } from './authorization-entry.ts';
import { callHash, readCall } from './call-hash.ts';
import type { EmptyenvError } from './errors.ts';
import type { Network } from './network.ts';
import { SERVER_PROOF } from './proof.ts';

/**
 * The host keeps a used nonce at least this many ledgers. The network setting
 * (`minTemporaryTtl`) is 720 on testnet and higher on mainnet.
 */
const NONCE_KEPT_LEDGERS = 700;
/** The account keeps a used token's call hash until the token expires. */
const EXPIRY_MARGIN_SECONDS = 60;

export interface Receipt {
  /**
   * The transaction that made the call. Undefined when someone else submitted
   * the same authorization first: the call was made once, but not by us.
   */
  hash: string | undefined;
}

/**
 * What the ledger says of an authorization:
 * - a receipt: the call was made.
 * - `open`: not used yet, and it still can be.
 * - `unused`: it can no longer be used, and never was.
 * - `forgotten`: too late to know, the ledger may have dropped its record.
 */
export type Usage = Receipt | 'open' | 'unused' | 'forgotten';

/**
 * Reads whether the ledger already holds this authorization as used.
 *
 * @param sent - hashes of our own transactions, to name the one that made the call
 * @throws the network error, if the server does not answer
 */
export async function readUsage(
  network: Network,
  authorization: Authorization,
  sent: readonly { hash: string }[],
): Promise<Usage> {
  const { entry } = authorization;
  const { entries, latestLedger } = await network.server.getLedgerEntries(...usedKeys(entry, network.passphrase));
  const hash = await firstSuccess(network.server, sent);
  if (hash || entries.length > 0) return { hash };
  if (latestLedger <= credentialsOf(entry).signatureExpirationLedger) return 'open';
  return isRemembered(authorization, latestLedger) ? 'unused' : 'forgotten';
}

/** Whether a rejection means that the authorization was already used. */
export function saysUsed({ refusal, message }: EmptyenvError): boolean {
  return refusal?.name === 'Replayed' || message.includes('Error(Auth, ExistingValue)');
}

/** Which of these transactions succeeded, if any. */
async function firstSuccess(
  server: rpc.Server,
  sent: readonly { hash: string }[],
): Promise<string | undefined> {
  for (const { hash } of sent) {
    const { status } = await server.getTransaction(hash);
    if (status === rpc.Api.GetTransactionStatus.SUCCESS) return hash;
  }
  return undefined;
}

/** Whether a use of this authorization would still be on the ledger. */
function isRemembered({ entry, createdAt }: Authorization, latestLedger: number): boolean {
  if (createdAt !== undefined && latestLedger <= createdAt + NONCE_KEPT_LEDGERS) return true;
  const expiry = tokenExpiry(entry);
  return expiry !== undefined && Date.now() / 1000 < expiry - EXPIRY_MARGIN_SECONDS;
}

/**
 * Ledger entries that exist only once the call was made: the host's nonce,
 * kept until the authorization expires, and for a token the account's record
 * of the call hash, kept until the token expires.
 */
function usedKeys(entry: xdr.SorobanAuthorizationEntry, passphrase: string): xdr.LedgerKey[] {
  const { address, nonce, signatureExpirationLedger } = credentialsOf(entry);
  const keys: xdr.ScVal[] = [xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce }))];
  if (usesToken(entry)) {
    const preimage = buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, passphrase);
    const call = readCall(preimage, hash(preimage.toXdr()), addressOf(entry));
    keys.push(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Used'), xdr.ScVal.scvBytes(callHash(call))]));
  }
  return keys.map((key) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: address,
        key,
        durability: xdr.ContractDataDurability.temporary,
      }),
    ),
  );
}

/** Whether the account was given a server's token, and not an owner's approval. */
function usesToken(entry: xdr.SorobanAuthorizationEntry): boolean {
  const { signature } = credentialsOf(entry);
  const kind = signature.type === 'scvVec' ? signature.vec?.[0] : undefined;
  return kind?.type === 'scvSymbol' && kind.value === SERVER_PROOF;
}

/** When the entry's token expires, in Unix seconds. */
function tokenExpiry(entry: xdr.SorobanAuthorizationEntry): number | undefined {
  const { signature } = credentialsOf(entry);
  const token = usesToken(entry) && signature.type === 'scvVec' ? signature.vec?.[1] : undefined;
  if (token?.type !== 'scvBytes') return undefined;
  try {
    const claims = new TextDecoder().decode(token.bytes.toBytes()).split('.')[1] ?? '';
    const { exp } = JSON.parse(atob(claims.replaceAll('-', '+').replaceAll('_', '/'))) as { exp?: unknown };
    return typeof exp === 'number' ? exp : undefined;
  } catch {
    // Unreadable: the caller then treats the record as possibly gone.
    return undefined;
  }
}
