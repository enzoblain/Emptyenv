/** The transaction that carries the call: built, simulated and signed by the fee key. */
import { type Keypair, Operation, rpc, type Transaction, TransactionBuilder, type xdr } from '@stellar/stellar-sdk';
import { addressOf, type Authorization, isExactly, type RequestedCall } from './authorization-entry.ts';
import { explainRejection, hostError, type Rejection } from './errors.ts';
import { type Network, readAccount } from './network.ts';

/** Most the fee key offers on top of the resource fee, in stroops. */
const INCLUSION_FEE = '10000';
/** A transaction not included by then never will be, and is built again. */
const TRANSACTION_SECONDS = 60;

/** No transaction can be built: its source account does not exist. */
export class MissingFeeAccount extends Error {
  override readonly message = 'the fee key has no account on this network; send it a few XLM';
}

/**
 * Builds the transaction, neither simulated nor signed.
 *
 * @param entry - the signed authorization, once there is one
 * @throws {MissingFeeAccount} if the fee key has no account
 * @throws the network error, if the server does not answer
 */
export async function buildTransaction(
  { server, passphrase }: Network,
  feeKey: Keypair,
  { contract, functionName, args }: RequestedCall,
  entry?: xdr.SorobanAuthorizationEntry,
): Promise<Transaction> {
  const operation = Operation.invokeContractFunction({
    contract,
    function: functionName,
    args,
    ...(entry && { auth: [entry] }),
  });
  const source = await readAccount(server, feeKey.publicKey());
  if (!source) throw new MissingFeeAccount();
  return new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: passphrase })
    .addOperation(operation)
    .setTimeout(TRANSACTION_SECONDS)
    .build();
}

/**
 * Builds the transaction, simulates it with the signed entry, and has the fee
 * key sign it. The first simulation did not run the account, so it lacked what
 * the account reads.
 *
 * @returns the transaction to send, or why the call would not pass
 * @throws the network error, if the server does not answer
 */
export async function prepareTransaction(
  network: Network,
  feeKey: Keypair,
  { request, entry }: Authorization,
): Promise<{ transaction: Transaction } | { rejection: Rejection }> {
  // Nothing may change the call between the signature and any attempt.
  if (!isExactly(entry, request)) {
    return failed('The authorization is not for the requested call. Nothing was sent.');
  }
  let raw: Transaction;
  try {
    raw = await buildTransaction(network, feeKey, request, entry);
  } catch (error) {
    if (error instanceof MissingFeeAccount) return failed(`The call was not sent: ${error.message}.`);
    throw error;
  }
  const simulation = await network.server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(simulation)) {
    return { rejection: explainRejection(hostError(simulation.error), simulation.events, addressOf(entry)) };
  }
  const transaction = rpc.assembleTransaction(raw, simulation).build();
  transaction.sign(feeKey);
  return { transaction };
}

function failed(message: string): { rejection: Rejection } {
  return { rejection: { kind: 'failed', message } };
}
