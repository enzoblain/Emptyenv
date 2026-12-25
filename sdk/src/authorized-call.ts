import {
  Account,
  Address,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  hash,
  Keypair,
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
/** An RPC server that accepts a request without answering must not stop us. */
const REQUEST_TIMEOUT_MS = 10_000;
/**
 * The host keeps a used nonce at least this many ledgers. The network setting
 * (`minTemporaryTtl`) is 720 on testnet and higher on mainnet.
 */
const NONCE_KEPT_LEDGERS = 700;
/** The account keeps a used token's call hash until the token expires. */
const EXPIRY_MARGIN_SECONDS = 60;

/** The one call that was asked for. Never taken from the RPC server's answers. */
interface RequestedCall {
  contract: string;
  functionName: string;
  args: xdr.ScVal[];
}

/** A transaction that was sent, and whether its result is known. */
interface Attempt {
  hash: string;
  /** Unix time after which it can no longer be included. */
  deadline: number;
  over: boolean;
}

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
  readonly #request: RequestedCall;
  readonly #entry: xdr.SorobanAuthorizationEntry;
  readonly #sent: Attempt[];
  /** Ledger before which the authorization did not exist; unknown if restored. */
  readonly #createdAt: number | undefined;
  /** Last ledger that accepts this authorization. */
  readonly validUntilLedger: number;

  private constructor(
    connection: Connection,
    request: RequestedCall,
    entry: xdr.SorobanAuthorizationEntry,
    { createdAt, sent = [] }: { createdAt?: number; sent?: Attempt[] },
  ) {
    ({ server: this.#server, passphrase: this.#passphrase } = connect(connection));
    this.#feeKey = connection.feeKey;
    this.#request = request;
    this.#entry = entry;
    this.#sent = sent;
    this.#createdAt = createdAt;
    this.validUntilLedger = credentialsOf(entry).signatureExpirationLedger;
  }

  /**
   * Simulates the call to learn what must be authorized, then has `from` sign.
   *
   * @throws {EmptyenvError} always with `retry: 'new'`: nothing was sent
   */
  static async create(options: CallOptions): Promise<AuthorizedCall> {
    const { from, contract, functionName, args } = options;
    const request: RequestedCall = { contract, functionName, args };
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
      const operation = operationFor(request);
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
    // The server chose this entry. Signing it unchecked would let the server
    // choose the recipient and the amount.
    if (!isExactly(entry, request)) {
      throw fail(
        'failed',
        'The RPC server answered with another call than the one requested. Nothing was signed. Check STELLAR_RPC_URL.',
      );
    }
    const signed = await authorizeEntry(
      entry,
      from,
      simulation.latestLedger + (options.validForLedgers ?? DEFAULT_VALID_FOR_LEDGERS),
      passphrase,
    );
    return new AuthorizedCall(options, request, signed, { createdAt: simulation.latestLedger });
  }

  /**
   * Rebuilds a call from {@link save}, for example in another run of the
   * function, to submit it without risking a second payment.
   *
   * @throws {EmptyenvError} with `retry: 'check'` if the text is not a saved
   *   call: it then cannot tell whether the call was made
   */
  static restore(saved: string, connection: Connection): AuthorizedCall {
    try {
      const { contract, functionName, args, entry, sent } = JSON.parse(saved) as SavedCall;
      const request = {
        contract,
        functionName,
        args: args.map((arg) => xdr.ScVal.fromXdr(arg, 'base64')),
      };
      const signed = xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64');
      if (!usesToken(signed) || !isExactly(signed, request)) throw new Error();
      return new AuthorizedCall(connection, request, signed, {
        sent: sent.map(([hash, deadline]) => ({
          hash: String(hash),
          deadline: Number(deadline),
          over: false,
        })),
      });
    } catch {
      throw new EmptyenvError(
        'uncertain',
        'This is not a saved call authorized by a server token. Look for the payment on the ledger before paying again.',
        { retry: 'check' },
      );
    }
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
    const saved: SavedCall = {
      contract: this.#request.contract,
      functionName: this.#request.functionName,
      args: this.#request.args.map((arg) => arg.toXdr('base64')),
      entry: this.#entry.toXdr('base64'),
      sent: this.#sent.map(({ hash, deadline }) => [hash, deadline]),
    };
    return JSON.stringify(saved);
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
    let problem = '';
    for (let failures = 0; failures < MAX_FAILURES; failures += 1) {
      if (failures > 0) await sleep(POLL_MS * failures);
      try {
        const receipt = await this.#state();
        if (receipt === 'unused') {
          throw this.#error('expired', 'The authorization expired unused: the call was not made.', {
            retry: 'new',
          });
        }
        if (receipt) return receipt;
        const result = await this.#attempt();
        if (typeof result === 'object') return result;
        problem = result;
      } catch (error) {
        if (!(error instanceof EmptyenvError)) problem = describe(error);
        else if (error.kind !== 'refused' && error.kind !== 'failed') throw error;
        else {
          // The call may have been made all the same: by an attempt whose answer
          // was lost, or by someone else with the same authorization.
          const made = await this.#madeDespite(error);
          if (typeof made === 'object') return made;
          problem = made;
        }
      }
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
   * @throws {EmptyenvError} if the network stays silent, or no longer remembers
   */
  async settle(): Promise<Receipt | undefined> {
    let failures = 0;
    for (;;) {
      try {
        const receipt = await this.#state();
        if (receipt) return receipt === 'unused' ? undefined : receipt;
        failures = 0;
      } catch (error) {
        if (error instanceof EmptyenvError) throw error;
        failures += 1;
        if (failures >= MAX_FAILURES) {
          throw this.#error(
            'uncertain',
            `Could not learn whether the call was made: ${describe(error)}. It may still be made until ledger ${this.validUntilLedger}.`,
          );
        }
      }
      await sleep(POLL_MS * 2);
    }
  }

  /** @returns the receipt, or the temporary problem that prevented the call */
  async #attempt(): Promise<Receipt | string> {
    const transaction = await this.#build();
    const attempt: Attempt = {
      hash: toHex(transaction.hash()),
      deadline: Number(transaction.timeBounds?.maxTime ?? 0),
      over: false,
    };
    this.#sent.push(attempt);
    let sent: rpc.Api.SendTransactionResponse | undefined;
    try {
      sent = await this.#server.sendTransaction(transaction);
    } catch {
      // The request may have arrived even though its answer did not.
    }
    if (sent?.status === 'ERROR') {
      attempt.over = true;
      return `the network rejected the transaction (${sent.errorResult?.result.type ?? 'no reason given'})`;
    }
    if (sent?.status === 'TRY_AGAIN_LATER') {
      attempt.over = true;
      return 'the network is busy';
    }
    return (await this.#wait(attempt)) ?? 'the transaction was not included in time';
  }

  /**
   * Looks for the call before a rejection is believed.
   *
   * @returns the receipt, or a problem that calls for another attempt
   * @throws {EmptyenvError} the rejection itself, once the call is known not to
   *   have been made
   */
  async #madeDespite(rejection: EmptyenvError): Promise<Receipt | string> {
    try {
      for (const attempt of this.#sent) {
        if (attempt.over) continue;
        try {
          const receipt = await this.#wait(attempt);
          if (receipt) return receipt;
        } catch (error) {
          // An older attempt failed too: the first rejection still stands.
          if (!(error instanceof EmptyenvError)) throw error;
        }
      }
      const receipt = await this.#state();
      if (typeof receipt === 'object') return receipt;
    } catch (error) {
      if (error instanceof EmptyenvError) throw error;
      return describe(error);
    }
    if (saysUsed(rejection)) return 'the authorization was used, but the network does not show by whom yet';
    throw rejection;
  }

  /**
   * Reads whether the ledger already holds this authorization as used.
   *
   * @returns the receipt, `unused` if it can no longer be used and never was, or
   *   undefined while it is still open
   * @throws {EmptyenvError} with `retry: 'check'` once the ledger may have
   *   forgotten
   */
  async #state(): Promise<Receipt | 'unused' | undefined> {
    const { entries, latestLedger } = await this.#server.getLedgerEntries(...this.#usedKeys());
    const hash = await this.#madeBy();
    if (hash || entries.length > 0) return { hash };
    if (latestLedger <= this.validUntilLedger) return undefined;
    if (this.#isRemembered(latestLedger)) return 'unused';
    throw this.#error(
      'uncertain',
      'Too much time has passed to know whether this call was made: the ledger no longer keeps its record. Look for it in the history of the account before paying again.',
      { retry: 'check' },
    );
  }

  /** Whether a use of this authorization would still be on the ledger. */
  #isRemembered(latestLedger: number): boolean {
    if (this.#createdAt !== undefined && latestLedger <= this.#createdAt + NONCE_KEPT_LEDGERS) {
      return true;
    }
    const expiry = tokenExpiry(this.#entry);
    return expiry !== undefined && Date.now() / 1000 < expiry - EXPIRY_MARGIN_SECONDS;
  }

  /** Which of our transactions made the call, if any. */
  async #madeBy(): Promise<string | undefined> {
    for (const { hash } of this.#sent) {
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
    // Nothing may change the call between the signature and any attempt.
    if (!isExactly(this.#entry, this.#request)) {
      throw this.#error('failed', 'The authorization is not for the requested call. Nothing was sent.');
    }
    let raw: Transaction;
    try {
      raw = await buildTransaction(
        this.#server,
        this.#passphrase,
        this.#feeKey,
        operationFor(this.#request, [this.#entry]),
      );
    } catch (error) {
      if (error instanceof MissingFeeAccount) throw this.#error('failed', `The call was not sent: ${error.message}.`);
      throw error;
    }
    const simulation = await this.#server.simulateTransaction(raw);
    if (rpc.Api.isSimulationError(simulation)) {
      throw this.#rejection(hostError(simulation.error), simulation.events);
    }
    const transaction = rpc.assembleTransaction(raw, simulation).build();
    transaction.sign(this.#feeKey);
    return transaction;
  }

  /**
   * @returns undefined if the transaction can no longer be included
   * @throws {EmptyenvError} if it failed on the ledger
   */
  async #wait(attempt: Attempt): Promise<Receipt | undefined> {
    for (;;) {
      await sleep(POLL_MS);
      const result = await this.#server.getTransaction(attempt.hash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: attempt.hash };
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
        attempt.over = true;
        throw this.#rejection(
          'the transaction failed on the ledger',
          result.diagnosticEventsXdr,
          attempt.hash,
        );
      }
      if (result.latestLedgerCloseTime > attempt.deadline) {
        attempt.over = true;
        return undefined;
      }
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
    server:
      server ??
      new rpc.Server(rpcUrl ?? (process.env.STELLAR_RPC_URL || TESTNET_RPC_URL), {
        timeout: REQUEST_TIMEOUT_MS,
      }),
    passphrase:
      networkPassphrase ?? (process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET),
  };
}

interface SavedCall {
  contract: string;
  functionName: string;
  args: string[];
  entry: string;
  sent: [hash: string, deadline: number][];
}

class MissingFeeAccount extends Error {
  override readonly message = 'the fee key has no account on this network; send it a few XLM';
}

/**
 * Reads an account's sequence number. Unlike `server.getAccount`, it does not
 * present an outage as a missing account.
 *
 * @returns undefined if the account does not exist
 * @throws the network error, if the server does not answer
 */
export async function readAccount(server: rpc.Server, address: string): Promise<Account | undefined> {
  const accountId = Keypair.fromPublicKey(address).xdrPublicKey();
  const { entries } = await server.getLedgerEntries(
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
  );
  const value = entries[0]?.val;
  return value?.type === 'account' ? new Account(address, value.value.seqNum.toString()) : undefined;
}

function operationFor(
  { contract, functionName, args }: RequestedCall,
  auth?: xdr.SorobanAuthorizationEntry[],
): xdr.Operation {
  return Operation.invokeContractFunction({
    contract,
    function: functionName,
    args,
    ...(auth && { auth }),
  });
}

/** Whether `entry` authorizes the requested call, byte for byte, and nothing else. */
function isExactly(entry: xdr.SorobanAuthorizationEntry, request: RequestedCall): boolean {
  const requested = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(request.contract).toScAddress(),
        functionName: request.functionName,
        args: request.args,
      }),
    ),
    subInvocations: [],
  });
  return entry.rootInvocation.toXdr('base64') === requested.toXdr('base64');
}

async function buildTransaction(
  server: rpc.Server,
  networkPassphrase: string,
  feeKey: Keypair,
  operation: xdr.Operation,
): Promise<Transaction> {
  const source = await readAccount(server, feeKey.publicKey());
  if (!source) throw new MissingFeeAccount();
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

/** Whether a rejection means that the authorization was already used. */
function saysUsed({ refusal, message }: EmptyenvError): boolean {
  return refusal?.name === 'Replayed' || message.includes('Error(Auth, ExistingValue)');
}

/**
 * Describes a network error without its request, which can hold the token.
 */
function describe(error: unknown): string {
  const status = (error as { response?: { status?: unknown } } | undefined)?.response?.status;
  if (typeof status === 'number') return `the RPC server answered HTTP ${status}`;
  if (error instanceof MissingFeeAccount) return error.message;
  return 'the RPC server could not be reached';
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
