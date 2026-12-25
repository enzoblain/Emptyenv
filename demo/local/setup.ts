import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Asset, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { readAccount } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import { deployAccount, fundAccount } from '../../cli/src/account.ts';
import { readKeySet } from '../../cli/src/issuer.ts';
import { ensureFunded, follow, formatAmount, type Network, RejectedError, testnet } from '../../cli/src/network.ts';
import { TestOwner } from '../../cli/src/owner.ts';
import { Store } from '../../cli/src/store.ts';
import { isCodeInstalled, patiently } from '../../scripts/demo/ledger.ts';
import { TEST_PROJECT } from '../lib/server/identity.ts';

const WASM = new URL('../../contracts/emptyenv_account.wasm', import.meta.url);
/** Circle's USDC on testnet: https://developers.circle.com/stablecoins/usdc-contract-addresses */
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const UNIT = 10_000_000n;
/** The site pays whole units, so both always leave half a unit to the attacks. */
const FUNDS = 30n * UNIT + UNIT / 2n;
const DAILY_CAP = 10n * UNIT + UNIT / 2n;
/** Most test XLM given for the USDC, of the 10,000 from friendbot. */
const MOST_XLM = '3000';
const TRANSACTION_SECONDS = 60;

/**
 * Makes everything the site needs on testnet, with throwaway keys and a test
 * issuer. Nothing is written to disk.
 *
 * @returns the environment of the site
 * @throws {NoAnswer} if testnet stays silent
 */
export async function setUp(say: (line: string) => void): Promise<Record<string, string>> {
  const patient = <T>(what: string, work: () => Promise<T>) => patiently(what, work, say);
  const network = testnet();
  const issuer = createTestIssuer({ projectId: TEST_PROJECT, announce: () => {} });
  const feeKey = Keypair.random();
  const recipient = Keypair.random();
  await Promise.all(
    [feeKey, recipient].map((key) => patient('fund an address with friendbot', () => ensureFunded(network, key.publicKey()))),
  );

  const bought = await patient('buy test USDC', buyUsdc(network, feeKey, recipient));
  say(bought ? `Bought ${formatAmount(FUNDS, 7)} of Circle's test USDC on testnet's exchange` : 'No test USDC for sale on testnet now: the site pays test XLM instead');
  const token = (bought ? USDC : Asset.native()).contractId(network.networkPassphrase);

  const installed = await patient('look for the contract code', () => isCodeInstalled(network));
  const { account } = await patient('deploy the account', () =>
    deployAccount(
      network,
      feeKey,
      {
        owner: new TestOwner().publicKey,
        token,
        dailyCap: DAILY_CAP,
        recipients: [recipient.publicKey()],
        issuer: issuer.issuer,
        projectId: TEST_PROJECT,
        keys: readKeySet(issuer.keySet()),
        keyDelay: 86_400n,
      },
      // Testnet is reset now and then, which removes the installed code.
      installed ? undefined : readFileSync(WASM),
    ),
  );
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-site-'));
  try {
    const store = new Store(folder);
    await patient('put money in the account', () => fundAccount(network, store, feeKey, account, token, FUNDS));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  say(`Account: https://stellar.expert/explorer/testnet/contract/${account}`);
  return {
    EMPTYENV_ACCOUNT_ID: account,
    DEMO_RECIPIENT: recipient.publicKey(),
    FEE_PAYER_SECRET_KEY: feeKey.secret(),
    DEMO_TOKENS: 'test-issuer',
    EMPTYENV_TEST_ISSUER_KEY: issuer.exportKey(),
  };
}

/**
 * Lets both addresses hold USDC and buys some, in one transaction. A repeated
 * attempt first looks for the transaction already sent.
 *
 * @returns a function to repeat until it says whether USDC was bought
 */
function buyUsdc(network: Network, feeKey: Keypair, recipient: Keypair): () => Promise<boolean> {
  const { server, networkPassphrase } = network;
  let pending: { hash: string; deadline: number } | undefined;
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
            destAmount: formatAmount(FUNDS, 7),
          }),
        )
        .setTimeout(TRANSACTION_SECONDS)
        .build();
      transaction.sign(feeKey, recipient);
      const sent = {
        hash: Buffer.from(transaction.hash()).toString('hex'),
        deadline: Number(transaction.timeBounds?.maxTime ?? 0),
      };
      pending = sent;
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
