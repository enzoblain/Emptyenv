/** The transaction that carries the call, paid for by the fee key. */
import { type Keypair, Operation, type Transaction, TransactionBuilder, type xdr } from '@stellar/stellar-sdk';
import type { RequestedCall } from './authorization-entry.ts';
import { MissingFeeAccount, type Network, readAccount } from './network.ts';

/** Most the fee key offers on top of the resource fee, in stroops. */
const INCLUSION_FEE = '10000';
/** A transaction not included by then never will be, and is built again. */
const TRANSACTION_SECONDS = 60;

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
