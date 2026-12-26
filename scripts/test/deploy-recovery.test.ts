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
    await bench.stops(bench.run(), /command failed[\s\S]*vercel/);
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

test('a project of the same name made by someone else is left alone', async () => {
  bench.setState({ projects: [{ id: 'prj_theirs', name: 'emptyenv-token-spike', createdAt: 1, env: {}, bypass: {} }] });
  await bench.stops(bench.run(), /did not create/);
  assert.deepEqual(bench.state().projects[0].env, {});
  assert.equal(bench.state().deployments.length, 0);
});

test('a rejected passkey stops before the money, and the next run asks again', async () => {
  bench.approve = () => {
    throw new CliError('Rejected on the passkey page. Nothing was changed.');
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

test('without a seller of USDC it stops, unless test XLM is accepted', async () => {
  bench.testnet.sellsUsdc = false;
  await bench.stops(bench.run(), /--test-xlm/);
  assert.equal(bench.testnet.deployed, 0);
  await bench.run({ testXlm: true });
  bench.assertDeployedOnce();
});

for (const command of ['api', 'env add', 'env list', 'deploy']) {
  test(`a sign-in lost before "vercel ${command}" stops with the command to run, and starts none`, async () => {
    bench.setState({ signsOutAt: command });
    await bench.stops(bench.run(), /You are not signed in to Vercel\. Sign in with: npx vercel login/);
    assert.equal(existsSync(join(bench.folder, 'sign-in-started')), false);
  });
}
