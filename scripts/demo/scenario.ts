/** The whole demo, step by step. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePayment } from 'emptyenv';
import { refusal } from '../../cli/shared/ledger.ts';
import { contractLink } from '../../cli/src/explorer.ts';
import { readBalance } from '../../cli/src/network.ts';
import { ownerActions, prepareOwnerAction } from '../../cli/src/owner-action.ts';
import { Store } from '../../cli/src/store.ts';
import { usePreviewToken, replay, tryOtherRefusals } from './refusals.ts';
import { type Print, Report } from './report.ts';
import { FUNDS, type Scene, XLM } from './scene.ts';
import { createScene } from './setup.ts';
import { submitOnce } from './submit-once.ts';
import { robServer } from './theft.ts';

const NOTICE = [
  'TEST TOKENS: the identity tokens in this demo are signed by a local test issuer, not by Vercel.',
  '- This proves what the contract accepts and refuses, on the real Stellar testnet.',
  "- It does not show how Vercel's own tokens behave: docs/token-spike.md gives the current state.",
];

/**
 * Runs the whole demo on testnet with keys made for this run only.
 *
 * @param print - receives every line; no line ever holds a token
 * @returns whether every result was the expected one
 * @throws {NoAnswer} if testnet stays silent, with the step that failed
 */
export async function demo(print: Print): Promise<boolean> {
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-demo-'));
  try {
    return await play(new Report(print), print, new Store(folder));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function play(report: Report, print: Print, store: Store): Promise<boolean> {
  for (const line of NOTICE) print(line);
  const scene = await createScene(report, store);
  const paid = await pay(scene);
  // Everything else attacks this payment.
  if (paid) {
    await robServer(scene);
    await replay(scene, paid);
    await usePreviewToken(scene);
    await tryOtherRefusals(scene);
    await pause(scene);
    await countMoney(scene);
  }
  report.summary();
  print('');
  for (const line of NOTICE) print(line);
  return report.allAsExpected;
}

/** @returns the transaction, or undefined if the payment was refused */
async function pay(scene: Scene): Promise<string | undefined> {
  const { shop, production } = scene;
  const { network, feeKey, token } = scene.stage;
  scene.report.step('A payment succeeds');
  const paid = await scene.patient(
    'pay 1 XLM',
    // `pay` in two steps, to keep the authorization if testnet fails midway.
    submitOnce(() =>
      preparePayment({ ...network, feeKey, from: scene.withToken(production), token, to: shop, amount: XLM }),
    ),
  );
  scene.sent('The server pays 1 XLM with vercelSigner', 'accepted', paid);
  return paid.result === 'accepted' ? paid.hash : undefined;
}

async function pause(scene: Scene): Promise<void> {
  const { owner, production } = scene;
  const { network, feeKey, account } = scene.stage;
  scene.report.step('The owner pauses the account');
  const paused = await scene.patient(
    'pause the account',
    submitOnce(() =>
      prepareOwnerAction({ network, feeKey, account, owner, action: ownerActions.setPaused(true), decimals: 7 }),
    ),
  );
  scene.sent('The owner uses the kill switch', 'accepted', paused);
  await scene.tried('A correct payment while paused', refusal(1), { from: scene.withToken(production) });
}

async function countMoney(scene: Scene): Promise<void> {
  scene.report.step('Where the money is');
  const { network, token, account } = scene.stage;
  const left = await scene.patient('read a balance', () => readBalance(network, token, account));
  scene.report.case({
    title: 'Only the two accepted payments left the account',
    expected: `${(FUNDS - 2n * XLM) / XLM} XLM left of ${FUNDS / XLM}`,
    actual: `${Number(left) / Number(XLM)} XLM left of ${FUNDS / XLM}`,
    evidence: contractLink(account),
  });
}
