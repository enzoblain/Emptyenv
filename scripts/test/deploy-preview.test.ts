/** The preview deployment, and the temporary access to it that no run may leave open. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { DeployBench } from './deploy-bench.ts';

let bench: DeployBench;
beforeEach(() => {
  bench = new DeployBench();
});
afterEach(() => bench.stop());

const BY_HAND = /may remain[\s\S]*Protection Bypass for Automation, "emptyenv deploy, temporary"/;

test('a preview that cannot be reached leaves one step by hand, whose transaction is checked', async () => {
  bench.site.previewOpen = false;
  await bench.stops(bench.run(), /--preview-transaction <hash>/);
  assert.deepEqual(bench.bypasses(), [], 'the temporary access is revoked');
  const { payment } = bench.steps;
  await bench.stops(bench.run({ previewTransaction: payment!.transaction }), /is not a payment refused, 18/);
  const { hash } = await bench.site.refusedPayment();
  await bench.run({ previewTransaction: hash });
  bench.assertDeployedOnce();
});

test('an access whose creation had no answer is revoked', async () => {
  bench.setState({ losesAccess: true });
  await bench.stops(bench.run(), /socket closed/);
  assert.equal(bench.bypasses().length, 0);
  await bench.run();
  bench.assertDeployedOnce();
});

for (const how of ['whole', 'cut']) {
  test(`an answer that holds the new secret is not shown when the command fails after it (${how})`, async () => {
    bench.setState({ diesAfterAnswer: how });
    await bench.stops(bench.run(), /command failed[\s\S]*WARN! a warning/);
    assert.doesNotMatch(bench.printed.join('\n'), /b{31}|protectionBypass/);
    assert.deepEqual(bench.bypasses(), []);
  });
}

test('a failed revocation is never followed by "Done", also after the step by hand', async () => {
  bench.setState({ fails: '"revoke"' });
  await bench.stops(bench.run(), BY_HAND);
  assert.equal(bench.bypasses().length, 1);
  await bench.stops(bench.run(), BY_HAND);
  const { hash } = await bench.site.refusedPayment();
  await bench.stops(bench.run({ previewTransaction: hash }), BY_HAND);
  assert.doesNotMatch(bench.printed.join('\n'), /Done\./);
  bench.setState({ fails: undefined });
  await bench.run({ previewTransaction: hash });
  bench.assertDeployedOnce();
});

test('a failed last revocation, after a successful deployment, is not followed by "Done" either', async () => {
  // The last page checked: only the final cleanup is left.
  bench.site.onRequest = (path) => {
    if (path !== '/api/environment' || !bench.steps.refusal) return;
    const current = bench.state();
    current.projects[1].bypass = { left: { note: 'emptyenv deploy, temporary' } };
    bench.setState({ ...current, ignoresRevocation: true });
  };
  await bench.stops(bench.run(), BY_HAND);
  assert.ok(bench.steps.refusal, 'everything else was done');
  assert.doesNotMatch(bench.printed.join('\n'), /Done\./);
  bench.site.onRequest = () => {};
  bench.setState({ ignoresRevocation: false });
  await bench.run();
  bench.assertDeployedOnce();
});

test('a revocation that did nothing is noticed', async () => {
  bench.setState({ ignoresRevocation: true });
  await bench.stops(bench.run(), BY_HAND);
  bench.setState({ ignoresRevocation: false });
  await bench.run();
  bench.assertDeployedOnce();
});

test('the access is revoked before the site is deployed again', async () => {
  const open: number[] = [];
  bench.site.onRequest = (path) => {
    if (path === '/' && bench.site.asked.length > 0) open.push(bench.bypasses().length);
  };
  await bench.run();
  assert.equal(open[0], 0);
});

test('an access left by any earlier run is revoked by the next one', async () => {
  await bench.run();
  const current = bench.state();
  current.projects[1].bypass = { left: { note: 'emptyenv deploy, temporary' }, theirs: { note: 'CI of someone' } };
  bench.setState(current);
  const open: string[][] = [];
  bench.site.onRequest = () => open.push(bench.bypasses());
  await bench.run();
  assert.deepEqual(open[0], ['theirs'], 'before anything else');
  assert.deepEqual(bench.bypasses(), ['theirs']);
});

test('Ctrl+C while the preview pays revokes the access, and the next run continues', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  let open = 0;
  bench.site.onRequest = (path) => {
    if (path !== '/api/attack/preview') return;
    open = bench.bypasses().length;
    resolve();
  };
  await bench.stops(bench.run({}, 'yes', promise), /Interrupted/);
  assert.equal(open, 1, 'it was open at that moment');
  assert.equal(bench.bypasses().length, 0);
  // The interrupted work must not go on behind the user's back.
  const calls = bench.calls().length;
  for (const start = Date.now(); Date.now() - start < 500; ) await new Promise(setImmediate);
  assert.equal(bench.calls().length, calls);
  bench.site.onRequest = () => {};
  await bench.run();
  assert.equal(bench.testnet.deployed, 1);
  assert.equal(bench.bypasses().length, 0);
});

test('Ctrl+C ends a deployment that is running', async () => {
  bench.setState({ hangs: true });
  let over = false;
  const deploying = async () => {
    // Also ends if the run fails before: the test must fail, not wait for ever.
    while (!over && !bench.calls().some(({ command }) => command === 'deploy')) await new Promise(setImmediate);
  };
  const start = Date.now();
  await bench.stops(bench.run({}, 'yes', deploying()), /Interrupted/).finally(() => (over = true));
  assert.ok(Date.now() - start < 30_000);
});

test('signed out with an access still open, it says where to remove it', async () => {
  bench.setState({ fails: '"revoke"' });
  await bench.stops(bench.run(), BY_HAND);
  bench.printed = [];
  bench.setState({ user: undefined });
  await bench.stops(bench.run(), /npx vercel@[\d.]+ login/);
  assert.match(bench.printed.join('\n'), BY_HAND);
});

test('a preview that failed is replaced by a new one', async () => {
  bench.site.previewBroken = true;
  await bench.stops(bench.run(), /a variable is missing/);
  bench.site.previewBroken = false;
  await bench.run();
  bench.assertDeployedOnce();
  assert.equal(new Set(bench.site.asked).size, 2);
});
