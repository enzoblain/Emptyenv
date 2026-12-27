/** The plan of the dry run must be what a run really does: the user approves it. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { readRules } from '../../cli/src/account.ts';
import { formatAmount, readBalance } from '../../cli/src/network.ts';
import { plan } from '../deploy/plan.ts';
import { DeployBench } from './deploy-bench.ts';

let bench: DeployBench;
let planned: string;
beforeEach(() => {
  bench = new DeployBench();
  planned = plan({ team: 'my-team', spike: { asked: 0, id: 'prj_spike' }, site: { asked: 0, id: 'prj_site' } }, { spike: 1, site: 6 });
});
afterEach(() => bench.stop());

/** What a command receives on stdin. The plan describes what is secret or not known yet. */
function received(input: string): string {
  const [, access] = /^(?:\{")?(generate|revoke)\b/.exec(input) ?? [];
  return access ?? (input.startsWith('{') ? input : input && 'a value');
}

/** The copied files are in a new folder each time. */
const written = (args: string, input = '') => `${args.replace(/--cwd (<.*?>|\S+)/, '--cwd <copy>')} < ${received(input)}`;

const changes = (command: string) => /^(env add|deploy) | -X /.test(command);

test('the plan gives every Vercel command of a run, and no other', async () => {
  await bench.run();
  const announced = [...planned.matchAll(/^ {5}vercel (.*?)(?: {3}< (.*))?$/gm)].map(([, args, input]) => written(args!, input));
  const made = bench.calls().map(({ args, input }) => written(args.join(' ').replace(' --non-interactive', '').replace(' --scope my-team', ''), input));
  assert.deepEqual(made.filter(changes), announced.filter(changes), 'the same changes, in the same order');
  // Announced in words: "Every run starts and ends by looking for such a secret".
  const search = 'api /v9/projects/prj_site < ';
  assert.ok(made.includes(search));
  assert.deepEqual([...new Set(made)].filter((command) => command !== search), [...new Set(announced)]);
});

test('the plan gives every request to the deployed functions, and no other', async () => {
  const asked = new Set<string>();
  // The issuer's keys are public, and `sent` is not a request.
  bench.site.onRequest = (path) => void (path.startsWith('/api/') && asked.add(path));
  await bench.run();
  assert.deepEqual([...asked], [...new Set(planned.match(/\/api\/[\w/-]+/g))]);
});

test('the plan gives the amounts that the account receives', async () => {
  await bench.run();
  const { account, network, token, feeKey } = bench.stage();
  const { daily_cap, spent_today } = await readRules(network, account);
  const funds = (await readBalance(network, token, account)) + spent_today;
  const bought = funds + (await readBalance(network, token, feeKey.publicKey()));
  const [, buys] = /buy (\S+) test USDC/.exec(planned)!;
  const [, cap, balance] = /Cap (\S+) a day, one recipient, balance (\S+)/.exec(planned)!;
  assert.deepEqual([buys, cap, balance], [bought, daily_cap, funds].map((amount) => formatAmount(amount, 7)));
});
