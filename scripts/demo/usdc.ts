import { Asset, type Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { readAccount } from 'emptyenv';
import { follow, formatAmount, type Network, type Pending, RejectedError } from '../../cli/src/network.ts';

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
  let pending = sent;
  return async () => {
    if (!pending) {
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
      pending = {
        hash: Buffer.from(transaction.hash()).toString('hex'),
        deadline: Number(transaction.timeBounds?.maxTime ?? 0),
      };
      remember(pending);
      const { status } = await server.sendTransaction(transaction);
      if (status === 'ERROR' || status === 'TRY_AGAIN_LATER') {
        pending = undefined;
        throw new Error(`the network did not take the transaction (${status})`);
      }
    }
    try {
      if (await follow(server, pending)) return true;
    } catch (error) {
      // It failed on the ledger: nobody sells USDC at this price.
      if (error instanceof RejectedError) return false;
      throw error;
    }
    pending = undefined;
    throw new Error('the transaction was not included in time');
  };
}
