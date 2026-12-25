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
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { hostError, REFUSALS } from 'emptyenv';
import { CliError } from './failure.ts';

const DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org';
const FEE = '10000';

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
    server: new rpc.Server(process.env.STELLAR_RPC_URL || DEFAULT_RPC_URL),
    networkPassphrase,
  };
}

/**
 * Sends one operation signed by `key`, for calls that no Emptyenv account
 * authorizes.
 *
 * @returns what the operation returned and its transaction hash
 * @throws {CliError} if it fails
 */
export async function submit(
  { server, networkPassphrase }: Network,
  key: Keypair,
  operation: xdr.Operation,
): Promise<{ value: xdr.ScVal | undefined; hash: string }> {
  const source = await server.getAccount(key.publicKey());
  const raw = new TransactionBuilder(source, { fee: FEE, networkPassphrase })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const simulation = await server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(simulation)) throw new CliError(explain(simulation.error));
  const transaction = rpc.assembleTransaction(raw, simulation).build();
  transaction.sign(key);
  const { hash, status } = await server.sendTransaction(transaction);
  if (status === 'ERROR' || status === 'TRY_AGAIN_LATER') {
    throw new CliError(`The network did not accept the transaction (${status}). Try again.`);
  }
  const result = await server.pollTransaction(hash, { attempts: 60 });
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new CliError(`Transaction ${hash} did not succeed (${result.status}).`);
  }
  return { value: result.returnValue, hash };
}

/**
 * Calls a function that only reads.
 *
 * @throws {CliError} if it fails, for example when the contract does not exist
 */
export async function read(
  network: Network,
  contract: string,
  functionName: string,
  args: xdr.ScVal[] = [],
): Promise<unknown> {
  // Reading needs no real account: nothing is signed or paid.
  const nobody = new Account(StrKey.encodeEd25519PublicKey(new Uint8Array(32)), '0');
  const simulation = await network.server.simulateTransaction(
    new TransactionBuilder(nobody, { fee: '100', networkPassphrase: network.networkPassphrase })
      .addOperation(Operation.invokeContractFunction({ contract, function: functionName, args }))
      .setTimeout(60)
      .build(),
  );
  if (rpc.Api.isSimulationError(simulation)) {
    throw new CliError(`Reading ${functionName} from ${contract} failed: ${explain(simulation.error)}`);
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

function explain(error: string): string {
  const reason = hostError(error);
  const code = Number(/^Error\(Contract, #(\d+)\)$/.exec(reason)?.[1]);
  return REFUSALS[code] ? `${REFUSALS[code].message} (${code} ${REFUSALS[code].name})` : `${reason}.`;
}
