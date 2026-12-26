/** Pays: a token transfer as one {@link AuthorizedCall}. */
import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import type { Payer } from './authorize.ts';
import { AuthorizedCall } from './authorized-call.ts';
import type { Connection } from './network.ts';
import type { Receipt } from './usage.ts';

export interface PaymentOptions extends Connection {
  from: Payer;
  /** Address of the token contract. */
  token: string;
  to: string;
  /** In the token's smallest unit. */
  amount: bigint;
  validForLedgers?: number;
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
