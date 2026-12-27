/** What can fail during a deployment, and how the next run continues. */
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { CliError } from '../../cli/src/failure.ts';
import { DeployBench } from './deploy-bench.ts';

let bench: DeployBench;
beforeEach(() => {
  bench = new DeployBench();
});
afterEach(() => bench.stop());

for (const command of ['api', 'env add', 'env list', 'deploy']) {
  test(`a failure of "vercel ${command}" is explained without the secret, and the next run continues`, async () => {
    await bench.run().catch(() => {});
    // Start over with only the account done, so that every later step is met.
    rmSync(join(bench.root, '.emptyenv'), { recursive: true });
    bench.setState({ projects: [], fails: command });
    [bench.created, bench.site.paid] = [0, 0];
    bench.testnet.deployed = 0;
    await bench.stops(bench.run(), new RegExp(`command failed[\\s\\S]*${command} failed${command === 'deploy' ? '[\\s\\S]*a hint about the build[\\s\\S]*vercel.com/my-team/build-log' : ''}`));
    const { spikeKey, feeKey } = bench.steps;
    for (const secret of [spikeKey, feeKey]) assert.ok(!secret || !bench.printed.join('\n').includes(secret));
    bench.setState({ fails: undefined });
    await bench.run();
    bench.assertDeployedOnce();
  });
}

test('a project whose creation had no answer is found again, not made twice', async () => {
  bench.setState({ losesCreation: true });
  await bench.stops(bench.run(), /socket closed/);
  await bench.run();
  bench.assertDeployedOnce();
});

test('an account with other settings than the ones asked for gets no money', async () => {
  bench.testnet.account.cap = 1n;
  // The attempt that creates it must already notice: it is not repeated once it succeeds.
  await bench.stops(bench.run(), /^Account C\w+ does not have the requested settings\. Do not send money to it\.$/);
  assert.doesNotMatch(bench.printed.join('\n'), /testnet problem|trying again/);
  assert.equal(bench.testnet.deployed, 1);
  assert.deepEqual([bench.steps.account, bench.steps.funded], [undefined, undefined]);
});

test('a project of the same name made by someone else is left alone', async () => {
  bench.setState({ projects: [{ id: 'prj_theirs', name: 'emptyenv-token-spike', createdAt: 1, env: {}, bypass: {} }] });
  await bench.stops(bench.run(), /did not create/);
  assert.deepEqual(bench.state().projects[0].env, {});
  assert.equal(bench.state().deployments.length, 0);
});

test('a rejected passkey stops before the money, and the next run asks again', async () => {
  bench.approve = () => {
    throw new CliError('Rejected on the passkey page. This action was not done.');
  };
  await bench.stops(bench.run(), /Rejected/);
  assert.equal(bench.steps.funded, undefined);
  bench.approve = () => {};
  await bench.run();
  bench.assertDeployedOnce();
});

test('transactions whose answer was lost are not sent twice', async () => {
  bench.testnet.losesAnswers = true;
  await bench.run();
  bench.assertDeployedOnce();
});

test('a payment whose answer was lost is sent again in its sealed form', async () => {
  let lost = 0;
  bench.site.onRequest = (path) => {
    if (path === 'sent') {
      lost += 1;
      throw new Error('socket closed');
    }
  };
  await bench.stops(bench.run(), /payment\/send of the site did not work/);
  assert.ok(lost > 1);
  assert.equal(bench.site.paid, 1);
  bench.site.onRequest = () => {};
  await bench.run();
  bench.assertDeployedOnce();
});

test('a purchase whose result is unknown is looked for, not made again', async () => {
  bench.testnet.beforeAnswer = (method) => {
    if (method === 'getTransaction') throw new Error('socket closed');
  };
  await assert.rejects(bench.run(), /did not complete this step: buy test USDC/);
  assert.equal(bench.testnet.purchases, 1);
  bench.testnet.beforeAnswer = () => {};
  await bench.run();
  assert.equal(bench.testnet.purchases, 1);
  bench.assertDeployedOnce();
});

for (const [what, change] of [
  ['made', (steps: Record<string, unknown>) => (steps.token = 'USDC')],
  ['not made', () => {}],
] as const) {
  test(`a purchase that testnet forgot, and that was ${what}, has a way out`, async () => {
    bench.testnet.beforeAnswer = (method) => {
      if (method === 'getTransaction') throw new Error('socket closed');
    };
    let message = '';
    await assert.rejects(bench.run(), (error: Error) => Boolean((message = error.message)));
    const { purchase, feeKey } = bench.steps;
    assert.ok(message.includes(`/tx/${purchase!.hash}`) && message.includes(`in ${bench.progressFile}, delete the field "purchase"`));
    assert.match(message, /by "token": "USDC"[\s\S]*never delete the folder/);
    bench.testnet.beforeAnswer = () => {};
    bench.editProgress((steps) => {
      delete steps.purchase;
      change(steps);
    });
    await bench.run();
    assert.equal(bench.testnet.purchases, what === 'made' ? 1 : 2);
    assert.equal(bench.steps.feeKey, feeKey);
    bench.assertDeployedOnce();
  });
}

test('an account that was created and funded just before a stop is found again', async () => {
  bench.setState({ fails: 'env list' });
  await bench.stops(bench.run(), /command failed/);
  bench.setState({ fails: undefined });
  const { sent } = bench.testnet;
  // The ledger moved, but the run stopped before it could save it.
  bench.setSteps({ account: undefined, ownerChecked: undefined, funded: undefined });
  await bench.run();
  assert.equal(bench.testnet.sent, sent + 2, 'only the payment and the refused one');
  bench.assertDeployedOnce();
});

test('an account that holds less than planned still gets its money', async () => {
  bench.setState({ fails: 'env list' });
  await bench.stops(bench.run(), /command failed/);
  bench.setState({ fails: undefined });
  const { sent } = bench.testnet;
  bench.testnet.accountBalance = 10_000_000n;
  bench.setSteps({ funded: undefined });
  await bench.run();
  assert.equal(bench.testnet.sent, sent + 3, 'the money, the payment and the refused one');
});

test('a site project that was deleted is not replaced: the account trusts only the first', async () => {
  await bench.run();
  bench.setState({ projects: bench.state().projects.filter(({ name }: { name: string }) => name !== 'emptyenv-demo') });
  await bench.stops(bench.run(), /emptyenv-demo was deleted or renamed/);
  assert.equal(bench.project('emptyenv-demo'), undefined);
  assert.equal(bench.testnet.deployed, 1);
});

test('without a seller of USDC it stops, unless test XLM is accepted', async () => {
  bench.testnet.sellsUsdc = false;
  await bench.stops(bench.run(), /--test-xlm/);
  assert.equal(bench.testnet.deployed, 0);
  await bench.run({ testXlm: true });
  bench.assertDeployedOnce();
});

test('without a connection it does not ask to sign in again', async () => {
  bench.setState({ offline: true });
  await bench.stops(bench.run(), /did not say who is signed in[\s\S]*Could not reach the Vercel API/);
  assert.doesNotMatch(bench.printed.join('\n'), /not signed in/);
  bench.setState({ offline: false });
  await bench.run();
  bench.assertDeployedOnce();
});

test('a CLI that could not be downloaded gives its reason, not raw JSON', async () => {
  bench.setState({ notDownloaded: true });
  await bench.stops(bench.run(), /did not start \(exit code 1\)\.\nnpm warn a warning\nThe program could not be downloaded$/);
});

test('variables that are already set are not set again', async () => {
  const added = () => bench.calls().filter(({ command }) => command === 'env add').length;
  bench.setState({ fails: 'env list' });
  await bench.stops(bench.run(), /command failed/);
  assert.equal(bench.steps.variablesSet, true);
  const before = added();
  bench.setState({ fails: undefined });
  await bench.run();
  assert.equal(added(), before);
  bench.assertDeployedOnce();
});

for (const command of ['api', 'env add', 'env list', 'deploy']) {
  test(`a sign-in lost before "vercel ${command}" stops with the command to run, and starts none`, async () => {
    bench.setState({ signsOutAt: command });
    await bench.stops(bench.run(), /You are not signed in to Vercel\. Sign in with: npx vercel@[\d.]+ login/);
    assert.equal(existsSync(join(bench.folder, 'sign-in-started')), false);
  });
}
