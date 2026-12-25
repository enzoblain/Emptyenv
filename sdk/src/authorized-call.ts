import {
  Address,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  hash,
  type Keypair,
  nativeToScVal,
  Networks,
  Operation,
  rpc,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { callHash, readCall } from './call-hash.ts';
import {
  EmptyenvError,
  type ErrorDetails,
  type ErrorKind,
  hostError,
  refusalCode,
  REFUSALS,
} from './errors.ts';
import type { AccountSigner } from './signer.ts';

const TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
/** About five minutes: the longest wait before a new payment is safe. */
const DEFAULT_VALID_FOR_LEDGERS = 60;
/** Most the fee key offers on top of the resource fee, in stroops. */
const INCLUSION_FEE = '10000';
/** A transaction not included by then never will be, and is built again. */
const TRANSACTION_SECONDS = 60;
const MAX_FAILURES = 5;
const POLL_MS = 1500;

/** Who the money comes from: a plain `Keypair`, or an Emptyenv account. */
export type Payer = Keypair | AccountSigner;

export interface Connection {
  /**
   * Pays network fees and submits transactions. It has no right over the money
   * of an Emptyenv account, and must not be the payer itself.
   */
  feeKey: Keypair;
  /** Defaults to `STELLAR_RPC_URL`, then to the public testnet server. */
  rpcUrl?: string;
  /** Defaults to `STELLAR_NETWORK_PASSPHRASE`, then to testnet. */
  networkPassphrase?: string;
  /** Replaces the server built from `rpcUrl`. */
  server?: rpc.Server;
}

export interface CallOptions extends Connection {
  from: Payer;
  /** The contract to call (`C...`). */
  contract: string;
  functionName: string;
  args: xdr.ScVal[];
  /** How long the authorization lives, in ledgers of about five seconds. */
  validForLedgers?: number;
}

export interface PaymentOptions extends Connection {
  from: Payer;
  /** Address of the token contract. */
  token: string;
  to: string;
  /** In the token's smallest unit. */
  amount: bigint;
  validForLedgers?: number;
}

export interface Receipt {
  /**
   * The transaction that made the call. Undefined when someone else submitted
   * the same authorization first: the call was made once, but not by us.
   */
  hash: string | undefined;
}

/**
 * Pays, and returns once the payment is on the ledger.
 *
 * It tries again by itself after a temporary failure, always with the same
 * authorization, so the recipient is paid at most once. **After an error, do
 * not simply call it again**: if `error.retry` is `same`, call
 * `error.call.submit()`.
 *
 * @throws {EmptyenvError}
 */
export async function pay(options: PaymentOptions): Promise<Receipt> {
  return (await preparePayment(options)).submit();
}

/**
 * Authorizes a payment without sending it. Use it instead of {@link pay} to
 * store `save()` before sending, when the function may be stopped midway.
 *
 * @throws {EmptyenvError}
 */
export function preparePayment({ token, to, amount, ...rest }: PaymentOptions): Promise<AuthorizedCall> {
  return AuthorizedCall.create({
    ...rest,
    contract: token,
    functionName: 'transfer',
    args: [
      new Address(rest.from.publicKey()).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ],
  });
}

/**
 * One contract call with its single-use authorization. However many times it is
 * submitted, the call is made at most once.
 */
export class AuthorizedCall {
  // Private fields stay out of logs and JSON: the entry contains the token.
  readonly #server: rpc.Server;
  readonly #passphrase: string;
  readonly #feeKey: Keypair;
  readonly #entry: xdr.SorobanAuthorizationEntry;
  readonly #sent: string[] = [];
  /** Last ledger that accepts this authorization. */
  readonly validUntilLedger: number;

  private constructor(connection: Connection, entry: xdr.SorobanAuthorizationEntry) {
    ({ server: this.#server, passphrase: this.#passphrase } = connect(connection));
    this.#feeKey = connection.feeKey;
    this.#entry = entry;
    this.validUntilLedger = credentialsOf(entry).signatureExpirationLedger;
  }

  /**
   * Simulates the call to learn what must be authorized, then has `from` sign.
   *
   * @throws {EmptyenvError} always with `retry: 'new'`: nothing was sent
   */
  static async create(options: CallOptions): Promise<AuthorizedCall> {
    const { from, contract, functionName, args } = options;
    const payer = from.publicKey();
    if (payer === options.feeKey.publicKey()) {
      // The payer would sign the transaction itself, with no authorization
      // entry, and nothing would make a second attempt harmless.
      throw new TypeError('the fee key must not be the payer');
    }
    const { server, passphrase } = connect(options);
    const fail = (kind: ErrorKind, message: string, details: Partial<ErrorDetails> = {}) =>
      new EmptyenvError(kind, message, { retry: 'new', ...details });

    let simulation: rpc.Api.SimulateTransactionResponse;
    try {
      const operation = Operation.invokeContractFunction({ contract, function: functionName, args });
      simulation = await server.simulateTransaction(
        await buildTransaction(server, passphrase, options.feeKey, operation),
      );
    } catch (error) {
      throw fail('failed', `Could not prepare the call: ${describe(error)}.`);
    }
    if (rpc.Api.isSimulationError(simulation)) {
      throw fail('failed', `The call would fail: ${hostError(simulation.error)}.`);
    }
    const [entry, ...others] = simulation.result?.auth ?? [];
    if (!entry || others.length > 0 || !isFor(entry, payer)) {
      throw fail('failed', `The call does not need the authorization of ${payer} alone.`);
    }
    const signed = await authorizeEntry(
      entry,
      from,
      simulation.latestLedger + (options.validForLedgers ?? DEFAULT_VALID_FOR_LEDGERS),
      passphrase,
    );
    return new AuthorizedCall(options, signed);
  }

  /**
   * Rebuilds a call from {@link save}, for example in another run of the
   * function, to submit it without risking a second payment.
   *
   * @throws {TypeError} if the text is not a call authorized by a server token
   */
  static restore(saved: string, connection: Connection): AuthorizedCall {
    let entry: xdr.SorobanAuthorizationEntry;
    try {
      entry = xdr.SorobanAuthorizationEntry.fromXdr(saved, 'base64');
      if (!usesToken(entry)) throw new Error();
    } catch {
      throw new TypeError('not a saved call authorized by a server token');
    }
    return new AuthorizedCall(connection, entry);
  }

  /**
   * Text to store before `submit()`, for {@link restore}. It contains the
   * token, which can only be used for this exact call: keep it private until
   * the call is sent, and out of logs.
   */
  save(): string {
    if (!usesToken(this.#entry)) {
      throw new TypeError('only a call authorized by a server token can be saved');
    }
    return this.#entry.toXdr('base64');
  }

  /**
   * Asks the network whether the call would pass now, without sending it.
   *
   * @throws {EmptyenvError} for example with the reason of a refusal
   */
  async simulate(): Promise<void> {
    try {
      await this.#build();
    } catch (error) {
      if (error instanceof EmptyenvError) throw error;
      throw this.#error('uncertain', `Could not simulate the call: ${describe(error)}.`);
    }
  }

  /**
   * Sends the call and waits for its result. Safe to call again after any
   * error: every attempt reuses the same authorization.
   *
   * @throws {EmptyenvError}
   */
  async submit(): Promise<Receipt> {
    let failures = 0;
    let problem = '';
    while (failures < MAX_FAILURES) {
      if (failures > 0) await sleep(POLL_MS * failures);
      try {
        const state = await this.#state();
        if (state.receipt) return state.receipt;
        if (state.expired) {
          throw this.#error('expired', 'The authorization expired unused: the call was not made.', {
            retry: 'new',
          });
        }

        const transaction = await this.#build();
        const sent = await this.#send(transaction);
        if (sent.status === 'ERROR') {
          problem = `the network rejected the transaction (${sent.errorResult?.result.type ?? 'no reason given'})`;
        } else if (sent.status === 'TRY_AGAIN_LATER') {
          problem = 'the network is busy';
        } else {
          const receipt = await this.#wait(transaction);
          if (receipt) return receipt;
          problem = 'the transaction was not included in time';
        }
      } catch (error) {
        if (error instanceof EmptyenvError) throw error;
        problem = describe(error);
      }
      failures += 1;
    }
    throw this.#error(
      'uncertain',
      `No confirmation after ${MAX_FAILURES} attempts: ${problem}. The call may still be made until ledger ${this.validUntilLedger}.`,
    );
  }

  /**
   * Waits until this authorization is used or dead. Afterwards a new payment
   * cannot be a second one.
   *
   * @returns the receipt if the call was made, `undefined` if it never will be
   */
  async settle(): Promise<Receipt | undefined> {
    for (;;) {
      const { receipt, expired } = await this.#state();
      if (receipt || expired) return receipt;
      await sleep(POLL_MS * 2);
    }
  }

  /** Reads whether the ledger already holds this authorization as used. */
  async #state(): Promise<{ receipt?: Receipt; expired: boolean }> {
    const { entries, latestLedger } = await this.#server.getLedgerEntries(...this.#usedKeys());
    if (entries.length > 0) return { receipt: { hash: await this.#madeBy() }, expired: false };
    if (latestLedger <= this.validUntilLedger) return { expired: false };
    // The host's own record disappears with the authorization, so our own
    // transactions have the last word.
    const hash = await this.#madeBy();
    return hash ? { receipt: { hash }, expired: false } : { expired: true };
  }

  /** Which of our transactions made the call, if any. */
  async #madeBy(): Promise<string | undefined> {
    for (const hash of this.#sent) {
      const { status } = await this.#server.getTransaction(hash);
      if (status === rpc.Api.GetTransactionStatus.SUCCESS) return hash;
    }
    return undefined;
  }

  /**
   * Ledger entries that exist only once the call was made: the host's nonce,
   * kept until the authorization expires, and for a token the account's record
   * of the call hash, kept until the token expires.
   */
  #usedKeys(): xdr.LedgerKey[] {
    const { address, nonce } = credentialsOf(this.#entry);
    const keys: xdr.ScVal[] = [xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce }))];
    if (usesToken(this.#entry)) {
      const preimage = buildAuthorizationEntryPreimage(
        this.#entry,
        this.validUntilLedger,
        this.#passphrase,
      );
      const call = readCall(preimage, hash(preimage.toXdr()), addressOf(this.#entry));
      keys.push(
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Used'), xdr.ScVal.scvBytes(callHash(call))]),
      );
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

  /**
   * Builds the transaction and simulates it with the signed entry. The first
   * simulation did not run the account, so it lacked what the account reads.
   */
  async #build(): Promise<Transaction> {
    const called = this.#entry.rootInvocation.function;
    if (called.type !== 'sorobanAuthorizedFunctionTypeContractFn') throw new TypeError('not a call');
    const raw = await buildTransaction(
      this.#server,
      this.#passphrase,
      this.#feeKey,
      Operation.invokeContractFunction({
        contract: Address.fromScAddress(called.contractFn.contractAddress).toString(),
        function: called.contractFn.functionName.toString(),
        args: called.contractFn.args,
        auth: [this.#entry],
      }),
    );
    const simulation = await this.#server.simulateTransaction(raw);
    if (rpc.Api.isSimulationError(simulation)) {
      throw this.#rejection(hostError(simulation.error), simulation.events);
    }
    const transaction = rpc.assembleTransaction(raw, simulation).build();
    transaction.sign(this.#feeKey);
    return transaction;
  }

  async #send(transaction: Transaction): Promise<{
    status: rpc.Api.SendTransactionStatus;
    errorResult?: xdr.TransactionResult;
  }> {
    this.#sent.push(toHex(transaction.hash()));
    try {
      return await this.#server.sendTransaction(transaction);
    } catch {
      // The request may have arrived even though its answer did not.
      return { status: 'PENDING' };
    }
  }

  /** @returns undefined if the transaction can no longer be included */
  async #wait(transaction: Transaction): Promise<Receipt | undefined> {
    const hash = toHex(transaction.hash());
    const deadline = Number(transaction.timeBounds?.maxTime ?? 0);
    for (;;) {
      await sleep(POLL_MS);
      const result = await this.#server.getTransaction(hash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash };
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw this.#rejection('the transaction failed on the ledger', result.diagnosticEventsXdr, hash);
      }
      if (result.latestLedgerCloseTime > deadline) return undefined;
    }
  }

  #rejection(reason: string, events: xdr.DiagnosticEvent[] | undefined, hash?: string): EmptyenvError {
    const code = refusalCode(events, addressOf(this.#entry));
    if (code === undefined) {
      return this.#error('failed', `The call failed: ${reason}.`, { hash });
    }
    const { name, message } = REFUSALS[code] ?? { name: 'Unknown', message: 'Unknown reason.' };
    return this.#error('refused', `${message} (${code} ${name})`, { hash, refusal: { code, name } });
  }

  #error(kind: ErrorKind, message: string, details: Partial<ErrorDetails> = {}): EmptyenvError {
    return new EmptyenvError(kind, message, { retry: 'same', call: this, ...details });
  }
}

function connect({ server, rpcUrl, networkPassphrase }: Connection) {
  return {
    server: server ?? new rpc.Server(rpcUrl ?? (process.env.STELLAR_RPC_URL || TESTNET_RPC_URL)),
    passphrase:
      networkPassphrase ?? (process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET),
  };
}

async function buildTransaction(
  server: rpc.Server,
  networkPassphrase: string,
  feeKey: Keypair,
  operation: xdr.Operation,
): Promise<Transaction> {
  const source = await server.getAccount(feeKey.publicKey());
  return new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase })
    .addOperation(operation)
    .setTimeout(TRANSACTION_SECONDS)
    .build();
}

function credentialsOf(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials {
  const { credentials } = entry;
  switch (credentials.type) {
    case 'sorobanCredentialsAddress':
    case 'sorobanCredentialsAddressV2':
      return credentials.value;
    default:
      throw new TypeError(`unsupported credentials: ${credentials.type}`);
  }
}

function addressOf(entry: xdr.SorobanAuthorizationEntry): string {
  return Address.fromScAddress(credentialsOf(entry).address).toString();
}

function isFor(entry: xdr.SorobanAuthorizationEntry, address: string): boolean {
  return entry.credentials.type !== 'sorobanCredentialsSourceAccount' && addressOf(entry) === address;
}

function usesToken(entry: xdr.SorobanAuthorizationEntry): boolean {
  const { signature } = credentialsOf(entry);
  const kind = signature.type === 'scvVec' ? signature.vec?.[0] : undefined;
  return kind?.type === 'scvSymbol' && kind.value === 'Server';
}

/**
 * Describes a network error without its request, which can hold the token.
 */
function describe(error: unknown): string {
  const status = (error as { response?: { status?: unknown } } | undefined)?.response?.status;
  if (typeof status === 'number') return `the RPC server answered HTTP ${status}`;
  if (error instanceof Error && /^Account not found/i.test(error.message)) {
    return 'the fee key has no account on this network; send it a few XLM';
  }
  return 'the RPC server could not be reached';
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
