/** The token spike: when it stops the deployment, and what is kept of it. */
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { SpikeReport } from '../deploy/report.ts';
import { DeployBench } from './deploy-bench.ts';
import { GOOD } from './fake-site.ts';

let bench: DeployBench;
beforeEach(() => {
  bench = new DeployBench();
});
afterEach(() => bench.stop());

/** Results are named to the second. */
const nextSecond = async () => {
  for (const start = Math.floor(Date.now() / 1000); Math.floor(Date.now() / 1000) === start; ) await new Promise(setImmediate);
};

for (const [reexchange, runs] of [['yes', 1], ['inconclusive', 3]] as const) {
  test(`a re-exchange that is "${reexchange}" stops before any account or site`, async () => {
    bench.site.reports = [{ ...GOOD, reexchange }];
    await bench.stops(bench.run(), /STOP[\s\S]*Vercel KMS[\s\S]*No account and no site[\s\S]*npx vercel@[\d.]+ project delete emptyenv-token-spike/);
    assert.equal(bench.site.measured, runs);
    assert.equal(bench.testnet.sent, 0);
    assert.equal(bench.project('emptyenv-demo'), undefined);
    assert.match(bench.read('docs/token-spike.md'), /use Vercel KMS/);
  });
}

test('a protection that covers production is named, not taken for a broken spike', async () => {
  bench.site.instead = (path) => (path === '/api/token-spike' ? new Response('sign in', { status: 401 }) : undefined);
  await bench.stops(bench.run(), /is not public[\s\S]*Standard Protection/);
  bench.site.instead = () => undefined;
  await bench.run();
  bench.assertDeployedOnce();
});

test('an inconclusive run followed by a "no" goes on', async () => {
  bench.site.reports = [{ ...GOOD, reexchange: 'inconclusive' }, GOOD];
  await bench.run();
  bench.assertDeployedOnce();
});

test('a token that the contract cannot read stops with the exact difference', async () => {
  bench.site.reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000, claimNames: ['iss', 'aud', 'exp', 'project_id', 'environment'] } }];
  await bench.stops(bench.run(), /missing claims: nbf[\s\S]*5000 bytes; the contract accepts 4096/);
  assert.equal(bench.testnet.sent, 0);
});

test('a report that must not be published is not kept, and the next run measures again', async () => {
  bench.site.reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, algorithm: 'my-team' } }, GOOD];
  await bench.stops(bench.run(), /should not be published/);
  assert.equal(bench.steps.measured, undefined);
  assert.deepEqual(bench.spikeFiles(), []);
  await bench.run();
  bench.assertDeployedOnce();
});

test('a result that is already in docs/ is never written again', async () => {
  await bench.run();
  const [file] = bench.spikeFiles();
  const reviewed = `${bench.read(`docs/${file}`)}\n`;
  writeFileSync(join(bench.root, 'docs', file!), reviewed);
  await bench.run();
  assert.equal(bench.read(`docs/${file}`), reviewed);
});

test('a stop is remembered: a plain rerun reports it again and measures nothing', async () => {
  const problem = { ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000 } };
  for (const [report, runs, reason] of [
    [{ ...GOOD, reexchange: 'yes' }, 1, /STOP[\s\S]*Vercel KMS/],
    [{ ...GOOD, reexchange: 'inconclusive' }, 3, /STOP[\s\S]*Vercel KMS/],
    [problem, 1, /STOP[\s\S]*5000 bytes/],
  ] as [SpikeReport, number, RegExp][]) {
    rmSync(join(bench.root, '.emptyenv'), { recursive: true, force: true });
    for (const name of bench.spikeFiles()) rmSync(join(bench.root, 'docs', name));
    bench.setState({ projects: [] });
    bench.site.measured = 0;
    bench.site.reports = [...Array<SpikeReport>(runs).fill(report), GOOD];
    await bench.stops(bench.run(), reason);
    const before = [bench.read('docs/token-spike.md'), ...bench.spikeFiles().map((name) => bench.read(`docs/${name}`))];
    await bench.stops(bench.run(), reason);
    // Even if the keys of the run were deleted: the evidence is in docs/ too.
    rmSync(join(bench.root, '.emptyenv'), { recursive: true });
    await bench.stops(bench.run(), reason);
    assert.equal(bench.site.measured, runs);
    assert.deepEqual([bench.read('docs/token-spike.md'), ...bench.spikeFiles().map((name) => bench.read(`docs/${name}`))], before);
    assert.equal(bench.testnet.sent, 0);
  }
});

test('measuring again keeps the earlier result, and a "yes" stays a stop', async () => {
  bench.site.reports = [{ ...GOOD, reexchange: 'yes' }, GOOD];
  await bench.stops(bench.run(), /STOP/);
  const [first] = bench.spikeFiles();
  const evidence = bench.read(`docs/${first}`);
  await nextSecond();
  await bench.stops(bench.run({ measureAgain: true }), /STOP[\s\S]*Vercel KMS/);
  assert.equal(bench.site.measured, 2);
  assert.equal(bench.spikeFiles().length, 2);
  assert.equal(bench.read(`docs/${first}`), evidence);
  assert.match(bench.read('docs/token-spike.md'), /re-exchange `yes`[\s\S]*re-exchange `no`[\s\S]*OIDC is out/);
  // The state alone is enough as well.
  for (const name of bench.spikeFiles()) rmSync(join(bench.root, 'docs', name));
  await bench.stops(bench.run(), /STOP[\s\S]*Vercel KMS/);
  assert.equal(bench.testnet.sent, 0);
});

test('measuring again can lift a stop that was not a "yes"', async () => {
  bench.site.reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000 } }, GOOD];
  await bench.stops(bench.run(), /5000 bytes/);
  await nextSecond();
  await bench.run({ measureAgain: true });
  bench.assertDeployedOnce();
});

test('an interruption between inconclusive runs does not give more tries', async () => {
  bench.site.reports = [{ ...GOOD, reexchange: 'inconclusive' }];
  bench.site.onRequest = (path) => {
    if (path === '/api/token-spike' && bench.site.measured === 2) throw new Error('socket closed');
  };
  await bench.stops(bench.run(), /did not report/);
  bench.site.onRequest = () => {};
  await bench.stops(bench.run(), /STOP/);
  assert.equal(bench.site.measured, 3);
});

test('the spike project can be deleted as advised, after a stop or after a pass', async () => {
  const without = () => bench.setState({ projects: bench.state().projects.filter(({ name }: { name: string }) => name !== 'emptyenv-token-spike') });
  bench.site.reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000 } }, GOOD];
  await bench.stops(bench.run(), /project delete/);
  without();
  await bench.stops(bench.run(), /5000 bytes/);
  await nextSecond();
  await bench.run({ measureAgain: true });
  without();
  await bench.run();
  assert.equal(bench.testnet.deployed, 1);
  assert.equal(bench.site.paid, 1);
});
