/**
 * A server function that pays, before and after Emptyenv. One line changes.
 *
 * It still reads a fee key, which submits the transaction and pays its network
 * fee. That key has no right over the money.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { pay, vercelSigner, type Receipt, type TokenSource } from 'emptyenv';

export async function payout(
  order: { to: string; amount: bigint; token: string },
  // Left out in an application: tokens then come from Vercel. The testnet run
  // passes its test issuer here, because only Vercel can run it with real ones.
  tokenSource?: TokenSource,
): Promise<Receipt> {
  // Before: const payer = Keypair.fromSecret(process.env.PAYER_SECRET_KEY!);
  const payer = vercelSigner({ account: process.env.EMPTYENV_ACCOUNT_ID!, tokenSource });

  const feeKey = Keypair.fromSecret(process.env.FEE_PAYER_SECRET_KEY!);
  return pay({ from: payer, feeKey, ...order });
}
