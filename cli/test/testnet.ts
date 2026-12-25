/**
 * Full run on testnet, with throwaway keys: creates an account, pays from a
 * sample function, meets refusals, and has the owner stop and restart it.
 *
 * Tokens come from the local test issuer and the main owner is a software key.
 * Not part of `npm test`: CI must not depend on a public network.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address, Asset, Keypair, Networks } from '@stellar/stellar-sdk';
import { AuthorizedCall, EmptyenvError, pay, preparePayment, vercelSigner, type TokenSource } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import { payout } from '../../sdk/examples/payout.ts';
import { run } from '../src/main.ts';
import { ensureFunded, read, testnet } from '../src/network.ts';
import { PasskeyPage } from '../src/passkey.ts';
import { Store } from '../src/store.ts';
import { findChrome, openTestBrowser } from './browser.ts';

const PROJECT = 'prj_emptyenv_test';
const XLM = 10_000_000n;
const token = Asset.native().contractId(Networks.TESTNET);

for (const name of ['FEE_PAYER_SECRET_KEY', 'EMPTYENV_TEST_OWNER_KEY', 'EMPTYENV_TEST_ISSUER_KEY', 'EMPTYENV_ACCOUNT_ID']) {
  // Never the developer's own keys.
  delete process.env[name];
}
const folder = mkdtempSync(join(tmpdir(), 'emptyenv-testnet-'));
const network = testnet();
const step = (what: string, result: string) => console.log(`\n## ${what}: ${result}`);
const link = (hash: string | undefined) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

async function refusal(what: string, payment: Promise<unknown>, code: number): Promise<void> {
  try {
    await payment;
  } catch (error) {
    assert.ok(error instanceof EmptyenvError, String(error));
    assert.equal(error.refusal?.code, code, error.message);
    step(what, `refused: ${error.message}`);
    return;
  }
  assert.fail(`${what} should have been refused`);
}

try {
  const store = new Store(folder);
  const recipient = Keypair.random();
  await ensureFunded(network, recipient.publicKey());
  const balance = () =>
    read(network, token, 'balance', [new Address(recipient.publicKey()).toScVal()]) as Promise<bigint>;
  const start = await balance();

  const create = ['create', '--project', PROJECT, '--test-issuer', '--cap', '5', '--recipient', recipient.publicKey()];
  const account = (await run([...create, '--owner', 'test'], store))!;
  await run(['fund', '--account', account, '--amount', '10'], store);

  process.env.EMPTYENV_ACCOUNT_ID = account;
  const issuer = createTestIssuer({ projectId: PROJECT, key: process.env.EMPTYENV_TEST_ISSUER_KEY! });
  const feeKey = Keypair.fromSecret(process.env.FEE_PAYER_SECRET_KEY!);
  const order = { to: recipient.publicKey(), amount: XLM, token };

  const first = await payout(order, issuer.tokenSource());
  step('The sample function pays 1 XLM', link(first.hash));
  assert.equal(await balance(), start + XLM);

  await refusal('Token from a preview deployment', payout(order, issuer.tokenSource({ environment: 'preview' })), 18);
  await refusal('Token for another call', payout(order, issuer.tokenSource({ aud: '00'.repeat(32) })), 16);
  await refusal('Token of another project', payout(order, issuer.tokenSource({ project_id: 'prj_other' })), 17);
  await refusal('More than the daily cap', payout({ ...order, amount: 5n * XLM }, issuer.tokenSource()), 7);
  await refusal('Unknown recipient', payout({ ...order, to: feeKey.publicKey() }, issuer.tokenSource()), 6);

  await run(['pause'], store);
  await refusal('Payment while paused', payout(order, issuer.tokenSource()), 1);
  await run(['resume'], store);

  // A function stopped after sending, then run again with what it had saved.
  const source: TokenSource = issuer.tokenSource();
  const call = await preparePayment({ from: vercelSigner({ account, tokenSource: source }), feeKey, ...order });
  const saved = call.save();
  step('Second payment, saved before sending', link((await call.submit()).hash));
  const resumed = await AuthorizedCall.restore(saved, { feeKey }).submit();
  assert.equal(resumed.hash, undefined);
  assert.equal(await balance(), start + 2n * XLM);
  step('The saved payment submitted again', 'recognized as already made, nothing sent');

  // The same call with a plain key, as before Emptyenv.
  const plain = Keypair.random();
  await ensureFunded(network, plain.publicKey());
  step('The same payment from a plain Keypair', link((await pay({ from: plain, feeKey, ...order })).hash));

  await run(['withdraw', '--to', feeKey.publicKey(), '--amount', '1'], store);
  await run(['status'], store);

  const chrome = findChrome();
  if (chrome) {
    const opened = Promise.withResolvers<string>();
    const running = run([...create, '--owner', 'passkey'], store, new PasskeyPage(opened.resolve));
    const browser = await openTestBrowser(chrome, await opened.promise);
    let stop = browser.confirmEveryStep();
    const guarded = (await running)!;
    stop();
    step('Account owned by a passkey of a virtual device in Chrome', guarded);
    // Same browser, because the passkey only exists there.
    for (const action of ['pause', 'resume']) {
      const next = Promise.withResolvers<string>();
      const done = run([action, '--account', guarded], store, new PasskeyPage(next.resolve));
      await browser.evaluate(`location.href = ${JSON.stringify(await next.promise)}`);
      stop = browser.confirmEveryStep();
      await done;
      stop();
    }
    await browser.close();
  } else {
    step('Passkey part', 'skipped, Chrome not found (set CHROME_PATH)');
  }
} finally {
  rmSync(folder, { recursive: true });
}
