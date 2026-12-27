import { type Keypair, rpc, type Transaction } from '@stellar/stellar-sdk';
import { addressOf, type Authorization, credentialsOf } from './authorization-entry.ts';
import { authorize, type CallOptions } from './authorize.ts';
import { EmptyenvError, type ErrorDetails, type ErrorKind, explainRejection } from './errors.ts';
import { toHex } from './hex.ts';
import { LedgerWatch } from './ledger-watch.ts';
import { connect, type Connection, describeFailure, type Network } from './network.ts';
import { parseCall, type SentTransaction, writeCall } from './saved-call.ts';
import { prepareTransaction } from './transaction.ts';
import { readUsage, type Receipt, saysUsed, type Usage } from './usage.ts';

const MAX_FAILURES = 5;
const POLL_MS = 1500;

interface Attempt extends SentTransaction {
  /** Whether its result is known. */
  over: boolean;
}

/**
 * One contract call with its single-use authorization. However many times it is
 * submitted, the call is made at most once.
 */
export class AuthorizedCall {
  // Private fields stay out of logs and JSON: the entry contains the token.
  readonly #network: Network;
  readonly #feeKey: Keypair;
  readonly #authorization: Authorization;
  readonly #attempts: Attempt[];
  /** Last ledger that accepts this authorization. */
  readonly validUntilLedger: number;

  private constructor(connection: Connection, authorization: Authorization, attempts: Attempt[] = []) {
    this.#network = connect(connection);
    this.#feeKey = connection.feeKey;
    this.#authorization = authorization;
    this.#attempts = attempts;
    this.validUntilLedger = credentialsOf(authorization.entry).signatureExpirationLedger;
  }

  /**
   * Simulates the call to learn what must be authorized, then has `from` sign.
   *
   * @throws {EmptyenvError} always with `retry: 'new'`: nothing was sent
   * @throws {TypeError} if the fee key is the payer
   */
  static async create(options: CallOptions): Promise<AuthorizedCall> {
    return new AuthorizedCall(options, await authorize(options));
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
      const { authorization, sent } = parseCall(saved);
      return new AuthorizedCall(connection, authorization, sent.map((transaction) => ({ ...transaction, over: false })));
    } catch {
      throw new EmptyenvError(
        'uncertain',
        'This is not a saved call. Look for the payment on the ledger before paying again.',
        { retry: 'check' },
      );
    }
  }

  /**
   * Text to store before `submit()`, for {@link restore}. It contains the
   * token or signature, which can only be used for this exact call: keep it
   * private until the call is sent, and out of logs.
   */
  save(): string {
    return writeCall(this.#authorization, this.#attempts);
  }

  /**
   * Asks the network whether the call would pass now, without sending it.
   *
   * @throws {EmptyenvError} for example with the reason of a refusal
   */
  async simulate(): Promise<void> {
    try {
      await this.#prepare();
    } catch (error) {
      if (error instanceof EmptyenvError) throw error;
      throw this.#error('uncertain', `Could not simulate the call: ${describeFailure(error)}.`);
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
    // One for all attempts: a failed request must not restart its count.
    const watch = new LedgerWatch();
    for (let failures = 0; failures < MAX_FAILURES; failures += 1) {
      if (failures > 0) await sleep(POLL_MS * failures);
      try {
        const usage = await this.#usage();
        if (usage === 'unused') {
          throw this.#error('expired', 'The authorization expired unused: the call was not made.', {
            retry: 'new',
          });
        }
        if (usage !== 'open') return usage;
        const result = await this.#attempt(watch);
        if (typeof result === 'object') return result;
        problem = result;
      } catch (error) {
        if (!(error instanceof EmptyenvError)) {
          problem = describeFailure(error);
          continue;
        }
        if (error.kind !== 'refused' && error.kind !== 'failed') throw error;
        // The call may have been made all the same: by an attempt whose answer
        // was lost, or by someone else with the same authorization.
        const made = await this.#madeDespite(error, watch);
        if (typeof made === 'object') return made;
        problem = made;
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
   * @throws {EmptyenvError} if the network stays silent or stuck, or no longer
   *   remembers
   */
  async settle(): Promise<Receipt | undefined> {
    let failures = 0;
    let stuck = false;
    const watch = new LedgerWatch();
    for (;;) {
      try {
        const usage = await this.#usage((latest) => (stuck = watch.isStuck(latest)));
        if (usage !== 'open') return usage === 'unused' ? undefined : usage;
        if (stuck) throw this.#stuck();
        failures = 0;
      } catch (error) {
        if (error instanceof EmptyenvError) throw error;
        failures += 1;
        if (failures >= MAX_FAILURES) {
          throw this.#error(
            'uncertain',
            `Could not learn whether the call was made: ${describeFailure(error)}. It may still be made until ledger ${this.validUntilLedger}.`,
          );
        }
      }
      await sleep(POLL_MS * 2);
    }
  }

  /** @returns the receipt, or the temporary problem that prevented the call */
  async #attempt(watch: LedgerWatch): Promise<Receipt | string> {
    const transaction = await this.#prepare();
    const attempt: Attempt = {
      hash: toHex(transaction.hash()),
      deadline: Number(transaction.timeBounds?.maxTime ?? 0),
      over: false,
    };
    this.#attempts.push(attempt);
    let sent: rpc.Api.SendTransactionResponse | undefined;
    try {
      sent = await this.#network.server.sendTransaction(transaction);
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
    return (await this.#wait(attempt, watch)) ?? 'the transaction was not included in time';
  }

  /**
   * Looks for the call before a rejection is believed.
   *
   * @returns the receipt, or a problem that calls for another attempt
   * @throws {EmptyenvError} the rejection itself, once the call is known not to
   *   have been made
   */
  async #madeDespite(rejection: EmptyenvError, watch: LedgerWatch): Promise<Receipt | string> {
    try {
      for (const attempt of this.#attempts) {
        if (attempt.over) continue;
        try {
          const receipt = await this.#wait(attempt, watch);
          if (receipt) return receipt;
        } catch (error) {
          // An older attempt failed too: the first rejection still stands. If
          // its result is unknown, the rejection would hide that.
          if (!(error instanceof EmptyenvError) || error.kind === 'uncertain') throw error;
        }
      }
      const usage = await this.#usage();
      if (typeof usage === 'object') return usage;
    } catch (error) {
      if (error instanceof EmptyenvError) throw error;
      return describeFailure(error);
    }
    if (saysUsed(rejection)) return 'the authorization was used, but the network does not show by whom yet';
    throw rejection;
  }

  /**
   * @throws {EmptyenvError} with `retry: 'check'` once the ledger may have
   *   forgotten
   */
  async #usage(onLedger?: (latest: number) => void): Promise<Exclude<Usage, 'forgotten'>> {
    const usage = await readUsage(this.#network, this.#authorization, this.#attempts, onLedger);
    if (usage !== 'forgotten') return usage;
    throw this.#error(
      'uncertain',
      'Too much time has passed to know whether this call was made: the ledger no longer keeps its record. Look for it in the history of the account before paying again.',
      { retry: 'check' },
    );
  }

  /** @throws {EmptyenvError} if the call would not pass */
  async #prepare(): Promise<Transaction> {
    const prepared = await prepareTransaction(this.#network, this.#feeKey, this.#authorization);
    if ('transaction' in prepared) return prepared.transaction;
    const { kind, message, refusal } = prepared.rejection;
    throw this.#error(kind, message, { refusal });
  }

  /**
   * @returns undefined if the transaction can no longer be included
   * @throws {EmptyenvError} if it failed on the ledger, or if the network is stuck
   */
  async #wait(attempt: Attempt, watch: LedgerWatch): Promise<Receipt | undefined> {
    for (;;) {
      await sleep(POLL_MS);
      const result = await this.#network.server.getTransaction(attempt.hash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: attempt.hash };
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
        attempt.over = true;
        const { kind, message, refusal } = explainRejection(
          'the transaction failed on the ledger',
          result.diagnosticEventsXdr,
          addressOf(this.#authorization.entry),
        );
        throw this.#error(kind, message, { hash: attempt.hash, refusal });
      }
      if (result.latestLedgerCloseTime > attempt.deadline) {
        attempt.over = true;
        return undefined;
      }
      if (watch.isStuck(result.latestLedgerCloseTime)) throw this.#stuck();
    }
  }

  #stuck(): EmptyenvError {
    return this.#error(
      'uncertain',
      `The RPC server shows no new ledger for 4 minutes, so it cannot tell whether the call was made. It may still be made until ledger ${this.validUntilLedger}.`,
      { serverStuck: true },
    );
  }

  #error(kind: ErrorKind, message: string, details: Partial<ErrorDetails> = {}): EmptyenvError {
    return new EmptyenvError(kind, message, { retry: 'same', call: this, ...details });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
