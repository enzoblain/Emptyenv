/** What the deployment checks on the public site, and its one payment. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { checkPayment } from '../deploy/site.ts';
import { DeployBench } from './deploy-bench.ts';

let bench: DeployBench;
beforeEach(() => {
  bench = new DeployBench();
});
afterEach(() => bench.stop());

const problem = (code: string) => Response.json({ problem: { code, message: `the problem ${code}` } }, { status: 503 });

for (const [what, path, answer, message] of [
  ['asks for a sign-in', '/', () => new Response('sign in', { status: 401 }), /is not public[\s\S]*Standard Protection/],
  ['pays from another account', '/api/status', () => Response.json({ account: 'another' }), /states another account: another/],
  [
    'has a test setting',
    '/api/environment',
    () => Response.json({ own: [{ name: 'DEMO_TOKENS' }], others: [] }),
    /Remove DEMO_TOKENS from the Vercel project/,
  ],
] as const) {
  test(`a site that ${what} stops before any payment`, async () => {
    bench.site.instead = (asked) => (asked === path ? answer() : undefined);
    await bench.stops(bench.run(), message);
    assert.equal(bench.site.paid, 0);
    assert.equal(bench.steps.sealed, undefined, 'none was asked for');
    bench.site.instead = () => undefined;
    await bench.run();
    bench.assertDeployedOnce();
  });
}

test('a payment that expired without being used is replaced', async () => {
  let expired = 0;
  bench.site.instead = (path) => {
    if (path !== '/api/payment/send' || expired > 0) return undefined;
    expired += 1;
    return problem('expired');
  };
  await bench.run();
  assert.equal(expired, 1);
  bench.assertDeployedOnce();
});

test('a payment without a known result is never replaced', async () => {
  bench.site.instead = (path) => (path === '/api/payment/send' ? problem('unclear') : undefined);
  await bench.stops(bench.run(), /no known result[\s\S]*before going on/);
  const { sealed } = bench.steps;
  assert.ok(sealed);
  await bench.stops(bench.run(), /no known result/);
  assert.equal(bench.steps.sealed, sealed);
  bench.site.instead = () => undefined;
  await bench.run();
  bench.assertDeployedOnce();
});

test('a payment too old for the preview to copy is made again, a recent one is not', async () => {
  bench.site.previewOpen = false;
  await bench.stops(bench.run(), /--preview-transaction/);
  const { payment } = bench.steps;
  const hoursAgo = (hours: number) => ({ payment: { ...payment, at: new Date(Date.now() - hours * 3_600_000).toISOString() } });
  bench.setSteps(hoursAgo(19));
  await bench.stops(bench.run(), /--preview-transaction/);
  assert.equal(bench.site.paid, 1);
  bench.setSteps(hoursAgo(21));
  await bench.stops(bench.run(), /--preview-transaction/);
  assert.equal(bench.site.paid, 2);
});

test('a payment from another account is not taken for the one of the site', async () => {
  await bench.run();
  const { network, token } = bench.stage();
  const { transaction } = bench.steps.payment!;
  const tools = { network, fetch: bench.site.fetch, say: () => {} };
  await assert.rejects(checkPayment(tools, transaction, token), /is not a payment that succeeded from/);
});
