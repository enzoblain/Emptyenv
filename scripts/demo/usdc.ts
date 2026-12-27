import { Asset, type Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { readAccount } from 'emptyenv';
import { formatAmount, type Network, type Pending } from '../../cli/src/network.ts';
import { sendOnce } from './send-once.ts';

/** Circle's USDC on testnet: https://developers.circle.com/stablecoins/usdc-contract-addresses */
export const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
/** Most test XLM given for the USDC, of the 10,000 from friendbot. */
const MOST_XLM = '3000';
const TRANSACTION_SECONDS = 60;

/**
 * Lets both addresses hold USDC and buys some for the fee key, in one
 * transaction. A repeated attempt first looks for the transaction already sent.
 *
 * @param amount - in USDC's smallest unit
 * @param sent - transaction of an earlier run without a known result
 * @param remember - receives the transaction before it is sent
 * @returns a function to repeat until it says whether USDC was bought
 */
export function buyUsdc(
  { server, networkPassphrase }: Network,
  feeKey: Keypair,
  recipient: Keypair,
  amount: bigint,
  sent?: Pending,
  remember: (pending: Pending) => void = () => {},
): () => Promise<boolean> {
  const build = async () => {
    const source = await readAccount(server, feeKey.publicKey());
    if (!source) throw new Error('the fee key has no account yet');
    const transaction = new TransactionBuilder(source, { fee: '10000', networkPassphrase })
      .addOperation(Operation.changeTrust({ asset: USDC }))
      .addOperation(Operation.changeTrust({ asset: USDC, source: recipient.publicKey() }))
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: MOST_XLM,
          destination: feeKey.publicKey(),
          destAsset: USDC,
          destAmount: formatAmount(amount, 7),
        }),
      )
      .setTimeout(TRANSACTION_SECONDS)
      .build();
    transaction.sign(feeKey, recipient);
    return transaction;
  };
  // If it failed on the ledger, nobody sells USDC at this price.
  return sendOnce(server, build, () => true, () => false, sent, remember);
}
