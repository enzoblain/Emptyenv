import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { createTestIssuer } from 'emptyenv/testing';
import { deployAccount } from '../../cli/src/deployment.ts';
import { contractLink } from '../../cli/src/explorer.ts';
import { readKeySet } from '../../cli/src/issuer.ts';
import { ensureFunded, formatAmount, testnet } from '../../cli/src/network.ts';
import { Store } from '../../cli/src/store.ts';
import { TestOwner } from '../../cli/src/test-keys.ts';
import { fundAccount } from '../../cli/src/transfer.ts';
import { isCodeInstalled, patiently } from '../../scripts/demo/ledger.ts';
import { buyUsdc, USDC } from '../../scripts/demo/usdc.ts';
import { TEST_PROJECT } from '../lib/server/identity.ts';

const WASM = new URL('../../contracts/emptyenv_account.wasm', import.meta.url);
const UNIT = 10_000_000n;
/** The site pays whole units, so both always leave half a unit to the attacks. */
const FUNDS = 30n * UNIT + UNIT / 2n;
const DAILY_CAP = 10n * UNIT + UNIT / 2n;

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

  const bought = await patient('buy test USDC', buyUsdc(network, feeKey, recipient, FUNDS));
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
  say(`Account: ${contractLink(account)}`);
  return {
    EMPTYENV_ACCOUNT_ID: account,
    DEMO_RECIPIENT: recipient.publicKey(),
    FEE_PAYER_SECRET_KEY: feeKey.secret(),
    DEMO_TOKENS: 'test-issuer',
    EMPTYENV_TEST_ISSUER_KEY: issuer.exportKey(),
  };
}
