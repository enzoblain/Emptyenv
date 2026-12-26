/** Has the payer sign one call, after checking that it is the requested one. */
import { authorizeEntry, type Keypair, rpc, type xdr } from '@stellar/stellar-sdk';
import { isExactly, isFor, type RequestedCall } from './authorization-entry.ts';
import { EmptyenvError, hostError } from './errors.ts';
import { connect, type Connection, describeFailure, type Network } from './network.ts';
import type { AccountSigner } from './signer.ts';
import { buildTransaction } from './transaction.ts';

/** About five minutes: the longest wait before a new payment is safe. */
const DEFAULT_VALID_FOR_LEDGERS = 60;

/** Who the money comes from: a plain `Keypair`, or an Emptyenv account. */
export type Payer = Keypair | AccountSigner;

export interface CallOptions extends Connection {
  from: Payer;
  /** The contract to call (`C...`). */
  contract: string;
  functionName: string;
  args: xdr.ScVal[];
  /** How long the authorization lives, in ledgers of about five seconds. */
  validForLedgers?: number;
}

/** A call and the signed entry that lets it be made once. */
export interface Authorization {
  request: RequestedCall;
  /** Contains the token or signature. */
  entry: xdr.SorobanAuthorizationEntry;
  /** Ledger before which the authorization did not exist. */
  createdAt: number | undefined;
}

/**
 * Simulates the call to learn what must be authorized, then has `from` sign.
 *
 * @throws {EmptyenvError} always with `retry: 'new'`: nothing was sent
 * @throws {TypeError} if the fee key is the payer
 */
export async function authorize(options: CallOptions): Promise<Authorization> {
  const { from, feeKey, contract, functionName, args } = options;
  const request: RequestedCall = { contract, functionName, args };
  const payer = from.publicKey();
  if (payer === feeKey.publicKey()) {
    // The payer would sign the transaction itself, with no authorization
    // entry, and nothing would make a second attempt harmless.
    throw new TypeError('the fee key must not be the payer');
  }
  const network = connect(options);
  const simulation = await simulateUnsigned(network, feeKey, request);
  const entry = await authorizeEntry(
    entryToSign(simulation, payer, request),
    from,
    simulation.latestLedger + (options.validForLedgers ?? DEFAULT_VALID_FOR_LEDGERS),
    network.passphrase,
  );
  return { request, entry, createdAt: simulation.latestLedger };
}

async function simulateUnsigned(
  network: Network,
  feeKey: Keypair,
  request: RequestedCall,
): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
  let simulation: rpc.Api.SimulateTransactionResponse;
  try {
    simulation = await network.server.simulateTransaction(await buildTransaction(network, feeKey, request));
  } catch (error) {
    throw notAuthorized(`Could not prepare the call: ${describeFailure(error)}.`);
  }
  if (rpc.Api.isSimulationError(simulation)) {
    throw notAuthorized(`The call would fail: ${hostError(simulation.error)}.`);
  }
  return simulation;
}

/**
 * The server chose the entry of its simulation. Signing it unchecked would let
 * the server choose the recipient and the amount.
 */
function entryToSign(
  simulation: rpc.Api.SimulateTransactionSuccessResponse,
  payer: string,
  request: RequestedCall,
): xdr.SorobanAuthorizationEntry {
  const [entry, ...others] = simulation.result?.auth ?? [];
  if (!entry || others.length > 0 || !isFor(entry, payer)) {
    throw notAuthorized(`The call does not need the authorization of ${payer} alone.`);
  }
  if (!isExactly(entry, request)) {
    throw notAuthorized(
      'The RPC server answered with another call than the one requested. Nothing was signed. Check STELLAR_RPC_URL.',
    );
  }
  return entry;
}

function notAuthorized(message: string): EmptyenvError {
  return new EmptyenvError('failed', message, { retry: 'new' });
}
