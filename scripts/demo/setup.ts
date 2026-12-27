/** The first step of the demo: a new account with money, on testnet. */
import { createHash } from 'node:crypto';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { createTestIssuer } from 'emptyenv/testing';
import type { Stage } from '../../cli/shared/ledger.ts';
import { patiently } from '../../cli/shared/patiently.ts';
import { deployTestAccount } from '../../cli/shared/test-account.ts';
import { CONTRACT_CODE } from '../../cli/src/deployment.ts';
import { contractLink, transactionLink } from '../../cli/src/explorer.ts';
import { ensureFunded, testnet } from '../../cli/src/network.ts';
import type { Store } from '../../cli/src/store.ts';
import { TestOwner } from '../../cli/src/test-keys.ts';
import { fundAccount } from '../../cli/src/transfer.ts';
import type { Report } from './report.ts';
import { DAILY_CAP, FUNDS, PROJECT, Scene } from './scene.ts';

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

  const rules = { owner: owner.publicKey, token, dailyCap: DAILY_CAP, recipients: [shop], projectId: PROJECT };
  const { account, hash: deployment } = await deployTestAccount(network, feeKey, issuer, rules, say);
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

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
