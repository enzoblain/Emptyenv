/** The first step of the demo: a new account with money, on testnet. */
import { readFileSync } from 'node:fs';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { createTestIssuer } from 'emptyenv/testing';
import { CONTRACT_CODE, deployAccount } from '../../cli/src/deployment.ts';
import { contractLink, transactionLink } from '../../cli/src/explorer.ts';
import { readKeySet } from '../../cli/src/issuer.ts';
import { ensureFunded, testnet } from '../../cli/src/network.ts';
import type { Store } from '../../cli/src/store.ts';
import { TestOwner } from '../../cli/src/test-keys.ts';
import { fundAccount } from '../../cli/src/transfer.ts';
import { isCodeInstalled, patiently, sha256, type Stage } from './ledger.ts';
import type { Report } from './report.ts';
import { DAILY_CAP, FUNDS, PROJECT, Scene } from './scene.ts';

const WASM = new URL('../../contracts/emptyenv_account.wasm', import.meta.url);

/**
 * Creates and funds the account, with keys made for this run only, and checks
 * that it runs the code of this repository.
 *
 * @param store - keeps the transfer of the money until its result is known
 */
export async function createScene(report: Report, store: Store): Promise<Scene> {
  const say = (line: string) => report.say(line);
  const patient = <T>(what: string, work: () => Promise<T>) => patiently(what, work, say);
  report.step('A new account on testnet, with throwaway keys');
  const network = testnet();
  // The demo's own notice replaces the issuer's own announcements.
  const issuer = createTestIssuer({ projectId: PROJECT, announce: () => {} });
  const owner = new TestOwner();
  const feeKey = Keypair.random();
  const shop = Keypair.random().publicKey();
  const token = Asset.native().contractId(network.networkPassphrase);
  await Promise.all([
    patient('fund the fee key with friendbot', () => ensureFunded(network, feeKey.publicKey())),
    patient('fund the recipient with friendbot', () => ensureFunded(network, shop)),
  ]);
  say('Fee key and recipient: funded with test XLM by friendbot');

  const installed = await patient('look for the contract code', () => isCodeInstalled(network));
  const { account, hash: deployment } = await patient('deploy the account', () =>
    deployAccount(
      network,
      feeKey,
      {
        owner: owner.publicKey,
        token,
        dailyCap: DAILY_CAP,
        recipients: [shop],
        issuer: issuer.issuer,
        projectId: PROJECT,
        keys: readKeySet(issuer.keySet()),
        keyDelay: 86_400n,
      },
      // Testnet is reset now and then, which removes the installed code.
      installed ? undefined : readFileSync(WASM),
    ),
  );
  const stage: Stage = { network, feeKey, account, token };
  say(`Account:  ${contractLink(account)}`);
  await patient('put 10 XLM in the account', () => fundAccount(network, store, feeKey, account, token, FUNDS));
  say('Rules:    5 XLM per day at most, to one recipient. The account holds 10 XLM.\n');

  const code = await patient('download the code of the account', () =>
    network.server.getContractWasmByContractId(account),
  );
  report.case({
    title: 'The account runs the code built from soroban/',
    expected: `SHA-256 ${CONTRACT_CODE}`,
    actual: `SHA-256 ${sha256(code)}`,
    because: 'Computed from the code downloaded from testnet. CI builds the same',
    evidence: transactionLink(deployment),
  });
  return new Scene(report, stage, { issuer, owner, shop });
}
