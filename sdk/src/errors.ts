import { Address, type xdr } from '@stellar/stellar-sdk';
import type { AuthorizedCall } from './authorized-call.ts';

/** Why an account refused a call: the errors of `docs/api.md`. */
export const REFUSALS: Readonly<Record<number, { name: string; message: string }>> = {
  1: { name: 'Paused', message: 'The owner paused this account.' },
  2: { name: 'UnsupportedContext', message: 'The authorization must hold exactly one contract call.' },
  3: { name: 'CallNotAllowed', message: "The server can only transfer the account's configured token." },
  4: { name: 'BadArguments', message: 'The transfer must go from this account to a plain address.' },
  5: { name: 'BadAmount', message: 'The amount must be greater than zero.' },
  6: { name: 'UnknownRecipient', message: "The recipient is not on the account's allow list." },
  7: { name: 'OverCap', message: 'The amount is more than what is left of the daily cap.' },
  8: { name: 'Replayed', message: 'This authorization was already used.' },
  10: { name: 'MalformedToken', message: 'The identity token is malformed or lacks a claim.' },
  11: { name: 'WrongAlgorithm', message: 'The identity token is not signed with RS256.' },
  12: { name: 'UnknownKey', message: 'The identity token is signed by a key the account does not trust.' },
  13: { name: 'KeyNotActive', message: "The issuer's key was added recently and is not active yet." },
  14: { name: 'BadSignature', message: "The identity token's signature is wrong." },
  15: { name: 'WrongIssuer', message: 'The identity token comes from another issuer.' },
  16: { name: 'WrongAudience', message: 'The identity token was issued for another call.' },
  17: { name: 'WrongProject', message: 'The identity token belongs to another project.' },
  18: { name: 'WrongEnvironment', message: 'The identity token does not come from a production deployment.' },
  19: { name: 'Expired', message: 'The identity token has expired.' },
  20: { name: 'NotYetValid', message: 'The identity token is not valid yet.' },
  21: { name: 'LifetimeTooLong', message: 'The identity token is valid for more than 24 hours.' },
  30: { name: 'BadOwnerProof', message: 'The passkey approval is not for this call, or the user was not verified.' },
  31: { name: 'BadConfig', message: 'A setting has an invalid value.' },
  32: { name: 'KeyExists', message: 'This issuer key is already registered.' },
  33: { name: 'NoSuchKey', message: 'This issuer key is not registered.' },
};

/**
 * What went wrong:
 * - `refused`: the account said no; see `refusal`.
 * - `token`: no usable identity token could be obtained.
 * - `failed`: the call or its transaction failed for another reason.
 * - `expired`: the authorization ran out without being used.
 * - `uncertain`: the network could not tell what happened.
 */
export type ErrorKind = 'refused' | 'token' | 'failed' | 'expired' | 'uncertain';

export interface ErrorDetails {
  /**
   * How to try again without paying twice:
   * - `new`: a new payment is safe, no usable authorization is left.
   * - `same`: this authorization can still be used, so call `call.submit()`
   *   again, or `call.settle()`.
   * - `check`: nobody can tell from this call whether it was made. Look for the
   *   payment in the account's history before paying again.
   */
  retry: 'new' | 'same' | 'check';
  refusal?: { code: number; name: string } | undefined;
  /** Transaction that failed on the ledger, if one was sent. */
  hash?: string | undefined;
  call?: AuthorizedCall | undefined;
  serverStuck?: boolean;
}

/** Every failure of this package. It never contains a token. */
export class EmptyenvError extends Error {
  override readonly name = 'EmptyenvError';
  readonly kind: ErrorKind;
  readonly retry: 'new' | 'same' | 'check';
  readonly refusal: { code: number; name: string } | undefined;
  readonly hash: string | undefined;
  /** The RPC server showed no new ledger for four minutes. Repeating at once would wait as long. */
  readonly serverStuck: boolean;
  /** The authorized call, to submit it again when `retry` is `same`. */
  declare readonly call: AuthorizedCall | undefined;

  constructor(kind: ErrorKind, message: string, details: ErrorDetails) {
    super(message);
    this.kind = kind;
    this.retry = details.retry;
    this.refusal = details.refusal;
    this.hash = details.hash;
    this.serverStuck = details.serverStuck ?? false;
    // Not enumerable, so that logging the error does not print the call.
    Object.defineProperty(this, 'call', { value: details.call, enumerable: false });
  }
}

/**
 * Finds the account's error code in diagnostic events. Returns nothing else
 * from them: they also contain the whole token.
 */
export function refusalCode(
  events: readonly xdr.DiagnosticEvent[] | undefined,
  account: string,
): number | undefined {
  for (const { event } of events ?? []) {
    const { topics, data } = event.body.value;
    if (data.type === 'scvVec') {
      const [label, address, error] = data.vec ?? [];
      if (
        label?.type === 'scvString' &&
        label.value === 'failed account authentication with error' &&
        address?.type === 'scvAddress' &&
        Address.fromScAddress(address.address).toString() === account
      ) {
        const code = contractCode(error);
        if (code !== undefined) return code;
      }
    }
    // Owner functions return their own errors instead of failing in the
    // authorization. The event must come from the account itself.
    const code = contractCode(topics[1]);
    if (
      code !== undefined &&
      event.contractId !== null &&
      Address.contract(event.contractId.toBytes()).toString() === account
    ) {
      return code;
    }
  }
  return undefined;
}

/** Why a call cannot be made, for an {@link EmptyenvError}. */
export interface Rejection {
  kind: 'refused' | 'failed';
  message: string;
  refusal?: { code: number; name: string };
}

/**
 * Says why the network rejected a call: the account's own reason if `events`
 * hold one, `reason` otherwise.
 */
export function explainRejection(
  reason: string,
  events: readonly xdr.DiagnosticEvent[] | undefined,
  account: string,
): Rejection {
  const code = refusalCode(events, account);
  if (code === undefined) return { kind: 'failed', message: `The call failed: ${reason}.` };
  const { name, message } = REFUSALS[code] ?? { name: 'Unknown', message: 'Unknown reason.' };
  return { kind: 'refused', message: `${message} (${code} ${name})`, refusal: { code, name } };
}

function contractCode(value: xdr.ScVal | undefined): number | undefined {
  return value?.type === 'scvError' && value.error.type === 'sceContract'
    ? value.error.contractCode
    : undefined;
}

/**
 * Keeps the host's error type and drops the rest of a simulation error, which
 * lists events and therefore the token.
 */
export function hostError(text: string): string {
  return /Error\(\w+, #?\w+\)/.exec(text)?.[0] ?? 'unknown error';
}
