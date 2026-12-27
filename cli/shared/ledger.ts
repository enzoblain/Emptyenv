/** What the demo and the site need from testnet beyond the SDK, which never sends a refused call. */
import {
  Address,
  authorizeEntry,
  type Keypair,
  nativeToScVal,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  type AccountSigner,
  AuthorizedCall,
  EmptyenvError,
  hostError,
  readAccount,
  refusalCode,
  REFUSALS,
} from 'emptyenv';
import { CONTRACT_CODE } from '../src/deployment.ts';
import type { Network } from '../src/network.ts';
import { sendOnce } from './send-once.ts';

const INCLUSION_FEE = '10000';
const TRANSACTION_SECONDS = 60;
/** The same as the SDK: about five minutes. */
const VALID_FOR_LEDGERS = 60;

/** What the host says when an account rejects a proof without a code of its own. */
export const NOT_AUTHORIZED = 'Error(Auth, InvalidAction)';

/** The account under test and who acts on it. */
export interface Stage {
  network: Network;
  feeKey: Keypair;
  account: string;
  token: string;
}

/** What the ledger or a simulation answered. */
export interface Outcome {
  /** `accepted`, or `refused, ` and the reason. */
  result: string;
  because?: string | undefined;
  /** Transaction, if one was sent. */
  hash?: string | undefined;
}

/** Arguments of a payment from the account. */
export function transferArgs({ account }: Stage, to: string, amount: bigint): xdr.ScVal[] {
  return [new Address(account).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: 'i128' })];
}

/** Asks testnet whether a call would pass. It is never sent, even if it would. */
export async function simulate(
  { network, feeKey }: Stage,
  from: AccountSigner,
  contract: string,
  functionName: string,
  args: xdr.ScVal[],
): Promise<Outcome> {
  try {
    const call = await AuthorizedCall.create({ ...network, feeKey, from, contract, functionName, args });
    await call.simulate();
    return { result: 'accepted' };
  } catch (error) {
    if (!(error instanceof EmptyenvError)) throw error;
    if (error.refusal) return refused(error.refusal.code);
    const reason = hostError(error.message);
    if (reason === 'unknown error') throw error;
    return {
      result: `refused, ${reason}`,
      because: reason === NOT_AUTHORIZED ? 'Testnet gives this same code for any proof that cannot be read or verified.' : undefined,
    };
  }
}

/** One payment with two proofs, and the resources that it needs if it passes. */
export interface Pair {
  good: xdr.Operation;
  bad: xdr.Operation;
  resources: xdr.SorobanTransactionData;
}

/**
 * Authorizes one payment twice, with the same nonce: only the proof differs.
 *
 * A refused call cannot be prepared by simulation. The good twin tells which
 * resources the bad one must declare to be judged by the account on the ledger,
 * and not stopped before for lack of them.
 */
export async function authorizeTwice(
  stage: Stage,
  to: string,
  amount: bigint,
  good: AccountSigner,
  bad: AccountSigner,
): Promise<Pair> {
  const { server, networkPassphrase } = stage.network;
  const operation = (auth?: xdr.SorobanAuthorizationEntry[]) =>
    Operation.invokeContractFunction({
      contract: stage.token,
      function: 'transfer',
      args: transferArgs(stage, to, amount),
      ...(auth && { auth }),
    });
  const unsigned = await succeed(server, await build(stage, operation()));
  const [entry] = unsigned.result?.auth ?? [];
  if (!entry) throw new Error('the simulation did not ask for an authorization');
  const [goodCall, badCall] = await Promise.all(
    [good, bad].map(async (signer) =>
      operation([await authorizeEntry(entry, signer, unsigned.latestLedger + VALID_FOR_LEDGERS, networkPassphrase)]),
    ),
  );
  const passing = await succeed(server, await build(stage, goodCall!));
  return { good: goodCall!, bad: badCall!, resources: passing.transactionData.build() };
}

/** A payment as the public ledger shows it: what anyone can copy. */
export async function copyFromLedger(
  { server, networkPassphrase }: Network,
  hash: string,
): Promise<{ operation: xdr.Operation; entry: xdr.SorobanAuthorizationEntry; resources: xdr.SorobanTransactionData }> {
  const found = await server.getTransaction(hash);
  if (found.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error('the payment is not visible yet');
  const envelope = found.envelopeXdr;
  const [call] = TransactionBuilder.fromXDR(envelope.toXdr('base64'), networkPassphrase).operations;
  const [entry] = call?.type === 'invokeHostFunction' ? (call.auth ?? []) : [];
  if (envelope.type !== 'envelopeTypeTx' || envelope.value.tx.ext.type !== 'sorobanData' || !entry) {
    throw new Error('the payment has an unknown form');
  }
  const [operation] = envelope.value.tx.operations;
  return { operation: operation!, entry, resources: envelope.value.tx.ext.value };
}

/**
 * Sends a call without simulating it, so that even a refusal is a transaction
 * on the ledger. The result can be asked for again: a transaction that may still
 * be included is followed, never sent a second time.
 */
export function sendUnchecked(
  stage: Stage,
  operation: xdr.Operation,
  resources: xdr.SorobanTransactionData,
): () => Promise<Outcome> {
  const { server } = stage.network;
  const signed = async () => {
    const transaction = await build(stage, operation, resources);
    transaction.sign(stage.feeKey);
    return transaction;
  };
  return sendOnce<Outcome>(server, signed, (hash) => ({ result: 'accepted', hash }), async (hash, error) => {
    const found = await server.getTransaction(hash);
    if (found.status !== rpc.Api.GetTransactionStatus.FAILED) throw error;
    const code = refusalCode(found.diagnosticEventsXdr, stage.account);
    // Without a code, the account may not be what refused it.
    return code === undefined ? { result: 'failed for another reason', hash } : { ...refused(code), hash };
  });
}

/** Whether the contract code is on testnet. It is not after a testnet reset. */
export async function isCodeInstalled({ server }: Network): Promise<boolean> {
  const hash = Buffer.from(CONTRACT_CODE, 'hex');
  const { entries } = await server.getLedgerEntries(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })));
  return entries.length > 0;
}

/** How the demo writes a refusal by the account. */
export function refusal(code: number): string {
  return `refused, ${code} ${REFUSALS[code]?.name ?? 'Unknown'}`;
}

/** A refusal by the account, with its reason. */
export function refused(code: number): Outcome {
  return { result: refusal(code), because: REFUSALS[code]?.message };
}

async function build({ network, feeKey }: Stage, operation: xdr.Operation, resources?: xdr.SorobanTransactionData) {
  const source = await readAccount(network.server, feeKey.publicKey());
  if (!source) throw new Error('the fee key has no account yet');
  const builder = new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: network.networkPassphrase })
    .addOperation(operation)
    .setTimeout(TRANSACTION_SECONDS);
  return (resources ? builder.setSorobanData(resources) : builder).build();
}

async function succeed(server: rpc.Server, transaction: Parameters<rpc.Server['simulateTransaction']>[0]) {
  const simulation = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(simulation)) throw new Error(`a valid payment failed: ${hostError(simulation.error)}`);
  return simulation;
}
