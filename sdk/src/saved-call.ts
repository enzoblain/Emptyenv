/**
 * The text of a saved call. Text written by an earlier version must stay
 * readable: a payment may be saved before an update and resumed after it.
 */
import { xdr } from '@stellar/stellar-sdk';
import { isExactly } from './authorization-entry.ts';
import type { Authorization } from './authorize.ts';

/** A transaction that was sent. */
export interface SentTransaction {
  hash: string;
  /** Unix time after which it can no longer be included. */
  deadline: number;
}

interface SavedCall {
  contract: string;
  functionName: string;
  args: string[];
  entry: string;
  createdAt?: number | undefined;
  sent: [hash: string, deadline: number][];
}

/** Writes a call as text. It contains the token or signature. */
export function writeCall(
  { request, entry, createdAt }: Authorization,
  sent: readonly SentTransaction[],
): string {
  const saved: SavedCall = {
    contract: request.contract,
    functionName: request.functionName,
    args: request.args.map((arg) => arg.toXdr('base64')),
    entry: entry.toXdr('base64'),
    createdAt,
    sent: sent.map(({ hash, deadline }) => [hash, deadline]),
  };
  return JSON.stringify(saved);
}

/**
 * Reads the text of {@link writeCall}.
 *
 * @throws if it is not a saved call, or if its entry is for another call
 */
export function parseCall(saved: string): { authorization: Authorization; sent: SentTransaction[] } {
  const { contract, functionName, args, entry, createdAt, sent } = JSON.parse(saved) as SavedCall;
  const request = {
    contract,
    functionName,
    args: args.map((arg) => xdr.ScVal.fromXdr(arg, 'base64')),
  };
  const signed = xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64');
  if (!isExactly(signed, request)) throw new Error('the entry is for another call');
  return {
    authorization: {
      request,
      entry: signed,
      createdAt: typeof createdAt === 'number' ? createdAt : undefined,
    },
    sent: sent.map(([hash, deadline]) => ({ hash: String(hash), deadline: Number(deadline) })),
  };
}
