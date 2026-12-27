import { AuthorizedCall, preparePayment, vercelSigner } from 'emptyenv';
import { copyFromLedger } from '../../../cli/shared/ledger.ts';
import type { AttackResult } from '../types.ts';
import { identity } from './identity.ts';
import { inTurn } from './in-turn.ts';
import { patient } from './patient.ts';
import { Trouble } from './problem.ts';
import { recentPayments } from './recent-payments.ts';
import { open, seal } from './seal.ts';
import { AMOUNT, settings, type Site } from './settings.ts';
import { readySite, site } from './site.ts';
import { forgetStatus, status } from './status.ts';

/** Payments looked at to find the one that an authorization made. */
const LOOKED_AT = 10;

/**
 * Authorizes the site's one payment, without sending it.
 *
 * The visitor's browser keeps the authorization, sealed: this server has no
 * memory shared by its instances. Sending it many times pays once, because it
 * works once. The amount and the recipient are inside.
 *
 * @throws {Trouble} if nothing can be paid now
 */
export async function startPayment(): Promise<{ payment: string }> {
  const { network, account, token, recipient, feeKey } = await readySite({ paying: true });
  const { tokens } = await identity();
  const from = vercelSigner({ account, tokenSource: tokens() });
  const call = await patient('authorize the payment', () =>
    preparePayment({ ...network, feeKey, from, token, to: recipient, amount: AMOUNT }),
  );
  return { payment: seal(call.save(), feeKey.secret()) };
}

/**
 * Sends a payment from {@link startPayment}. Safe to repeat until it answers.
 *
 * @throws {Trouble | EmptyenvError} the latter is `uncertain` if it may still be made
 */
export async function finishPayment(payment: string): Promise<AttackResult> {
  const { network, feeKey } = settings();
  const saved = open(payment, feeKey.secret());
  const call = AuthorizedCall.restore(saved, { ...network, feeKey });
  // Without money or fees, sending would only fail slowly and for no clear reason.
  forgetStatus();
  const { blocked } = await status().catch(() => ({ blocked: undefined }));
  if (blocked?.code === 'fees' || blocked?.code === 'funds') {
    const made = await patient('look for the payment', async () => transactionOf(await site(), saved));
    if (!made) throw new Trouble(blocked.code, blocked.message);
    return accepted(made, false);
  }
  const { hash } = await inTurn(() => call.submit());
  forgetStatus();
  if (hash) return accepted(hash, true);
  const transaction = await patient('find the payment', async () => {
    const found = await transactionOf(await site(), saved);
    if (!found) throw new Error('the payment was made, but its transaction is not visible yet');
    return found;
  });
  return accepted(transaction, false);
}

function accepted(transaction: string, now: boolean): AttackResult {
  return {
    checks: [
      {
        title: 'The server pays without a key to the money',
        expected: 'accepted',
        actual: 'accepted',
        evidence: { transaction },
      },
    ],
    note: now ? undefined : 'This payment had already been made by an earlier attempt. It was not made twice.',
  };
}

/** Finds which transaction used an authorization, if one is visible. */
async function transactionOf(where: Site, saved: string): Promise<string | undefined> {
  const { entry } = JSON.parse(saved) as { entry: string };
  for (const { transaction } of (await recentPayments(where)).slice(0, LOOKED_AT)) {
    const copy = await copyFromLedger(where.network, transaction);
    if (copy.entry.toXdr('base64') === entry) return transaction;
  }
  return undefined;
}
