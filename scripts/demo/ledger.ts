/** What the demo needs from testnet beyond the SDK, which never sends a refused call. */
import { createHash } from 'node:crypto';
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
  type Receipt,
  refusalCode,
  REFUSALS,
} from 'emptyenv';
import { CONTRACT_CODE } from '../../cli/src/deployment.ts';
import { follow, type Network, type Pending, RejectedError } from '../../cli/src/network.ts';

const INCLUSION_FEE = '10000';
const TRANSACTION_SECONDS = 60;
/** The same as the SDK: about five minutes. */
const VALID_FOR_LEDGERS = 60;
const ATTEMPTS = 6;
const PAUSE_MS = 3_000;
const STILL_WAITING_MS = 20_000;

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

/** Testnet did not answer, as opposed to answering something unexpected. */
export class NoAnswer extends Error {}

/**
 * Repeats `work` while testnet is slow or unreachable, and says so. `work` must
 * be harmless to repeat.
 *
 * @throws {NoAnswer} after the last attempt
 */
export async function patiently<T>(what: string, work: () => Promise<T>, say: (line: string) => void): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const reminder = setInterval(() => say(`... still waiting for testnet: ${what}`), STILL_WAITING_MS);
    try {
      return await work();
    } catch (error) {
      // The message only: a network error carries its whole request.
      const message = error instanceof Error ? error.message : 'no reason given';
      if (attempt === ATTEMPTS) throw new NoAnswer(`Testnet did not complete this step: ${what}. Last answer: ${message}`);
      say(`... testnet problem while trying to ${what}: ${message}`);
      say(`    trying again (${attempt + 1} of ${ATTEMPTS})`);
    } finally {
      clearInterval(reminder);
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS * attempt));
  }
}

/**
 * Makes a call that can safely be asked for again. The authorization is kept
 * before it is sent, and replaced only once the SDK knows that it never can be
 * used: an attempt never makes a second call.
 *
 * @param authorize - signs the call without sending it
 */
export function submitOnce(authorize: () => Promise<AuthorizedCall>): () => Promise<Outcome> {
  let call: AuthorizedCall | undefined;
  return async () => {
    call ??= await authorize();
    let receipt: Receipt;
    try {
      receipt = await call.submit();
    } catch (error) {
      if (error instanceof EmptyenvError) {
        if (error.refusal) return { ...refused(error.refusal.code), hash: error.hash };
        if (error.kind === 'expired' && error.retry === 'new') call = undefined;
      }
      throw error;
    }
    if (receipt.hash) return { result: 'accepted', hash: receipt.hash };
    // Made, but not known by which transaction. The next attempt only looks.
    throw new Error('the call was made, but its transaction is not visible yet');
  };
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
  let pending: Pending | undefined;
  return async () => {
    if (!pending) {
      const transaction = await build(stage, operation, resources);
      transaction.sign(stage.feeKey);
      const sent = {
        hash: Buffer.from(transaction.hash()).toString('hex'),
        deadline: Number(transaction.timeBounds?.maxTime ?? 0),
      };
      pending = sent;
      // If this throws, the transaction may have arrived: the next attempt looks.
      const { status } = await server.sendTransaction(transaction);
      if (status === 'ERROR' || status === 'TRY_AGAIN_LATER') {
        pending = undefined;
        throw new Error(`the network did not take the transaction (${status})`);
      }
    }
    const { hash } = pending;
    try {
      if (await follow(server, pending)) return { result: 'accepted', hash };
      pending = undefined;
    } catch (error) {
      if (!(error instanceof RejectedError)) throw error;
      const failed = await server.getTransaction(hash);
      if (failed.status !== rpc.Api.GetTransactionStatus.FAILED) throw error;
      const code = refusalCode(failed.diagnosticEventsXdr, stage.account);
      // Without a code, the account may not be what refused it.
      return code === undefined ? { result: 'failed for another reason', hash } : { ...refused(code), hash };
    }
    throw new Error('the transaction was not included in time');
  };
}

/** Whether the contract code is on testnet. It is not after a testnet reset. */
export async function isCodeInstalled({ server }: Network): Promise<boolean> {
  const hash = Buffer.from(CONTRACT_CODE, 'hex');
  const { entries } = await server.getLedgerEntries(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })));
  return entries.length > 0;
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** How the demo writes a refusal by the account. */
export function refusal(code: number): string {
  return `refused, ${code} ${REFUSALS[code]?.name ?? 'Unknown'}`;
}

function refused(code: number): Outcome {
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
