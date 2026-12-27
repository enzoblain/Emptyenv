import {
  Account,
  Address,
  Asset,
  type Keypair,
  Networks,
  Operation,
  rpc,
  scValToNative,
  StrKey,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { EmptyenvError, hostError, LedgerWatch, readAccount, REFUSALS, toHex } from 'emptyenv';
import { transactionLink } from './explorer.ts';
import { CliError } from './failure.ts';

const DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org';
const FEE = '10000';
const REQUEST_TIMEOUT_MS = 10_000;
const FRIENDBOT_TIMEOUT_MS = 60_000;
const TRANSACTION_SECONDS = 60;
const POLL_MS = 1_500;
const MAX_FAILURES = 5;

/** Which contract's error codes a failure uses. */
type ErrorSource = 'account' | 'token';

/** Codes of the Stellar asset contract that a transfer can return. */
const TOKEN_ERRORS: Record<number, string> = {
  6: 'the sender or the recipient has no account',
  8: 'the amount is negative',
  10: 'the balance is too low',
  11: 'the balance is frozen by the issuer',
  12: 'the amount is too large',
  13: 'the sender or the recipient has no trustline for this asset',
};

/** The network the command works on. Testnet only: the contract is not audited. */
export interface Network {
  server: rpc.Server;
  networkPassphrase: string;
}

/** @throws {CliError} if the environment names another network than testnet */
export function testnet(): Network {
  const networkPassphrase = process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
  if (networkPassphrase !== Networks.TESTNET) {
    throw new CliError('Emptyenv accounts can only be created on testnet: the contract is not audited.');
  }
  return {
    server: new rpc.Server(process.env.STELLAR_RPC_URL || DEFAULT_RPC_URL, {
      timeout: REQUEST_TIMEOUT_MS,
    }),
    networkPassphrase,
  };
}

/**
 * Gives an address test XLM if it has no account.
 *
 * @throws {CliError} if friendbot does not answer; the command can be run again
 */
export async function ensureFunded({ server }: Network, address: string): Promise<void> {
  if (await readAccount(server, address)) return;
  // Friendbot waits for the ledger, and is often slower than an RPC request.
  const friendbot = new rpc.Server(server.serverURL.toString(), { timeout: FRIENDBOT_TIMEOUT_MS });
  try {
    await friendbot.fundAddress(address);
  } catch {
    // Its transaction can be reported late: the account decides.
    if (!(await readAccount(server, address))) {
      throw new CliError(`Friendbot did not fund ${address}. Run the command again in a minute.`);
    }
  }
}

/** A transaction that was sent and whose result is not known yet. */
export interface Pending {
  hash: string;
  /** Unix time after which it can no longer be included. */
  deadline: number;
}

/** What it takes to find a signed transaction again, once it was sent. */
export function pendingOf(transaction: Transaction): Pending {
  return { hash: toHex(transaction.hash()), deadline: Number(transaction.timeBounds?.maxTime ?? 0) };
}

/**
 * Sends one operation signed by `key`, for calls that no Emptyenv account
 * authorizes. Once sent, only a definite answer ends the wait.
 *
 * @param onSend - receives the transaction before it leaves, to find it again
 * @returns what the operation returned and its transaction hash
 * @throws {CliError} if it fails, or with its hash if its result is unknown
 */
export async function submit(
  { server, networkPassphrase }: Network,
  key: Keypair,
  operation: xdr.Operation,
  { contract = 'account', onSend }: { contract?: ErrorSource; onSend?: (pending: Pending) => void } = {},
): Promise<{ value: xdr.ScVal | undefined; hash: string }> {
  const source = await readAccount(server, key.publicKey());
  if (!source) throw new CliError(`The fee key ${key.publicKey()} has no account on testnet. Send it a few XLM.`);
  const raw = new TransactionBuilder(source, { fee: FEE, networkPassphrase })
    .addOperation(operation)
    .setTimeout(TRANSACTION_SECONDS)
    .build();
  const simulation = await server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(simulation)) throw new CliError(explain(simulation.error, contract));
  const transaction = rpc.assembleTransaction(raw, simulation).build();
  transaction.sign(key);
  const pending = pendingOf(transaction);
  onSend?.(pending);
  let status: string | undefined;
  try {
    ({ status } = await server.sendTransaction(transaction));
  } catch {
    // It may have arrived even though the answer did not. `sendOnce` of the
    // demo throws here instead: it is repeated, and the outage announced.
  }
  if (status === 'ERROR' || status === 'TRY_AGAIN_LATER') {
    throw new RejectedError(`The network did not accept the transaction (${status}). Try again.`);
  }
  const result = await follow(server, pending);
  if (!result) throw new RejectedError(`Transaction ${pending.hash} was not included in time. Try again.`);
  return { value: result.returnValue, hash: pending.hash };
}

/** The transaction is known to have had no effect: sending another is safe. */
export class RejectedError extends CliError {}

/** The server is behind the network: until it moves again, no answer it gives is current. */
export class StuckServerError extends CliError {}

/** Whether a wait ended because the server is stuck, in this command or in the SDK. */
export function isServerStuck(error: unknown): boolean {
  return error instanceof StuckServerError || (error instanceof EmptyenvError && error.serverStuck);
}

/**
 * Waits for the result of a transaction, through temporary network errors.
 *
 * @returns undefined if it never was included and no longer can be
 * @throws {RejectedError} if it failed
 * @throws {StuckServerError} if the server shows no new ledger for four minutes
 * @throws {CliError} with its hash, if its result cannot be known
 */
export async function follow(
  server: rpc.Server,
  { hash, deadline }: Pending,
): Promise<rpc.Api.GetSuccessfulTransactionResponse | undefined> {
  // One for the whole wait: a failed request must not restart its count.
  const watch = new LedgerWatch();
  for (let failures = 0; failures < MAX_FAILURES; ) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * (failures + 1)));
    let result: rpc.Api.GetTransactionResponse;
    try {
      result = await server.getTransaction(hash);
    } catch {
      failures += 1;
      continue;
    }
    failures = 0;
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return result;
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new RejectedError(`Transaction ${hash} failed on the ledger.`);
    }
    // The server forgets old transactions: silence then proves nothing.
    if (result.oldestLedgerCloseTime >= deadline - TRANSACTION_SECONDS) break;
    if (result.latestLedgerCloseTime > deadline) return undefined;
    if (watch.isStuck(result.latestLedgerCloseTime)) {
      throw new StuckServerError(
        `The RPC server shows no new ledger for 4 minutes, so the result of transaction ${hash} is not known: it may have been made. Check ${transactionLink(hash)}, or set STELLAR_RPC_URL to another testnet server.`,
      );
    }
  }
  throw new CliError(
    `The result of transaction ${hash} is not known: it may have been made. Check ${transactionLink(hash)}.`,
  );
}

/**
 * Calls a function that only reads.
 *
 * @throws {CliError} if it fails, for example when the contract does not exist
 *   or the network does not answer
 */
export async function read(
  network: Network,
  contract: string,
  functionName: string,
  args: xdr.ScVal[] = [],
): Promise<unknown> {
  // Reading needs no real account: nothing is signed or paid.
  const nobody = new Account(StrKey.encodeEd25519PublicKey(new Uint8Array(32)), '0');
  const call = new TransactionBuilder(nobody, { fee: '100', networkPassphrase: network.networkPassphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: functionName, args }))
    .setTimeout(60)
    .build();
  let simulation: rpc.Api.SimulateTransactionResponse;
  try {
    simulation = await network.server.simulateTransaction(call);
  } catch (error) {
    // The message only: a network error carries its whole request.
    const reason = error instanceof Error ? error.message : 'no reason given';
    throw new CliError(`Testnet did not answer while reading ${functionName} from ${contract}: ${reason}`);
  }
  if (rpc.Api.isSimulationError(simulation)) {
    throw new CliError(`Reading ${functionName} from ${contract} failed: ${explain(simulation.error, 'account')}`);
  }
  return simulation.result && scValToNative(simulation.result.retval);
}

/**
 * Reads a token as people write it: `native` for XLM, `CODE:ISSUER`, or the
 * address of a token contract.
 */
export function tokenAddress(text: string, networkPassphrase: string): string {
  if (StrKey.isValidContract(text)) return text;
  if (text === 'native') return Asset.native().contractId(networkPassphrase);
  const [code, issuer, ...rest] = text.split(':');
  if (code && issuer && rest.length === 0 && StrKey.isValidEd25519PublicKey(issuer)) {
    return new Asset(code, issuer).contractId(networkPassphrase);
  }
  throw new CliError(`Write the token as native, CODE:ISSUER or a contract address (C...), not "${text}".`);
}

/** How many decimals a token's amounts are written with. */
export async function readDecimals(network: Network, token: string): Promise<number> {
  return Number(await read(network, token, 'decimals'));
}

/** How much of a token an address holds, in the token's smallest unit. */
export async function readBalance(network: Network, token: string, holder: string): Promise<bigint> {
  return (await read(network, token, 'balance', [new Address(holder).toScVal()])) as bigint;
}

/** Converts `1.5` to the token's smallest unit, without rounding. */
export function parseAmount(text: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  const fraction = match?.[2] ?? '';
  if (!match || fraction.length > decimals) {
    throw new CliError(`Write the amount like 12.5, with at most ${decimals} decimals, not "${text}".`);
  }
  return BigInt(match[1]! + fraction.padEnd(decimals, '0'));
}

/** The reverse of {@link parseAmount}. */
export function formatAmount(amount: bigint, decimals: number): string {
  const digits = amount.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

/** @throws {CliError} if `text` cannot receive a payment */
export function recipientAddress(text: string): string {
  if (StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text)) {
    return new Address(text).toString();
  }
  throw new CliError(`"${text}" is not an address (G... or C...).`);
}

function explain(error: string, source: ErrorSource): string {
  const reason = hostError(error);
  const code = Number(/^Error\(Contract, #(\d+)\)$/.exec(reason)?.[1]);
  if (source === 'token') {
    const meaning = TOKEN_ERRORS[code];
    return meaning ? `The token refused the transfer: ${meaning} (token error ${code}).` : `${reason}.`;
  }
  return REFUSALS[code] ? `${REFUSALS[code].message} (${code} ${REFUSALS[code].name})` : `${reason}.`;
}
