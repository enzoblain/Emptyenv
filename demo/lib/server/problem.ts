import { EmptyenvError } from 'emptyenv';
import { NoAnswer } from '../../../cli/shared/patiently.ts';
import type { Problem, ProblemCode } from '../types.ts';

/** A failure whose message was written for the visitor. */
export class Trouble extends Error {
  readonly code: ProblemCode;
  constructor(code: ProblemCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Why step 1 is closed for today. Said before a payment, or by the contract itself. */
export const CAP_REACHED: Problem = {
  code: 'cap',
  message: "Today's payments are used up: the contract itself refuses more until midnight UTC. The next steps still work.",
};

const SLOW: Problem = {
  code: 'slow',
  message: 'Stellar testnet did not answer in time. Try again in a minute, or check status.stellar.org.',
};

/**
 * Turns any failure into words that are safe to publish. The message of an
 * unknown error is dropped: network errors carry their request, which holds the
 * token, and sometimes a private RPC address.
 */
export function toProblem(error: unknown): Problem {
  if (error instanceof Trouble) return { code: error.code, message: error.message };
  if (error instanceof NoAnswer) return SLOW;
  if (error instanceof EmptyenvError) {
    switch (error.kind) {
      case 'refused':
        if (error.refusal?.name === 'OverCap') return CAP_REACHED;
        return { code: 'refused', message: `The account refused: ${error.message}` };
      case 'token':
        return {
          code: 'token',
          message: 'No identity token was issued for this call, so nothing was sent. Try again in a minute.',
        };
      case 'expired':
        return { code: 'expired', message: 'This payment expired before it was made. Nothing was paid: start a new one.' };
      case 'uncertain':
        return error.retry === 'check'
          ? {
              code: 'unclear',
              message: 'Too much time has passed to know whether this payment was made. Look for it on the account page.',
            }
          : SLOW;
      case 'failed':
        return SLOW;
    }
  }
  return SLOW;
}
