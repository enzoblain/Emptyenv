/** A whole deployment, what it leaves behind, and the command that starts it. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { realVercel } from '../deploy/vercel.ts';
import { DeployBench, ROOT, USER } from './deploy-bench.ts';
import { SITE } from './fake-site.ts';

let bench: DeployBench;
beforeEach(() => {
  bench = new DeployBench();
});
afterEach(() => bench.stop());

test('one run deploys everything, checks it and records the evidence', async () => {
  await bench.run();
  bench.assertDeployedOnce();
  assert.deepEqual(
    bench.state().deployments.map(({ project: name, target }: { project: string; target: string }) => [name, target]),
    [['emptyenv-token-spike', 'production'], ['emptyenv-demo', 'production'], ['emptyenv-demo', 'preview'], ['emptyenv-demo', 'production']],
  );
  const site = bench.project('emptyenv-demo');
  assert.equal(site.rootDirectory, 'demo');
  assert.equal(site.sourceFilesOutsideRootDirectory, true);
  assert.equal(site.nodeVersion, '24.x');
  assert.deepEqual(site.oidcTokenConfig, { issuerMode: 'team' });
  assert.equal(site.ssoProtection, undefined, 'the protection is not touched');
  assert.deepEqual(
    Object.entries(site.env as Record<string, { environments: string; type: string }>).map(([name, { environments, type }]) => [name, environments, type]),
    [
      ['EMPTYENV_ACCOUNT_ID', 'production,preview', 'config'],
      ['DEMO_RECIPIENT', 'production,preview', 'config'],
      ['FEE_PAYER_SECRET_KEY', 'production,preview', 'secret'],
    ],
  );
  assert.match(bench.read('docs/token-spike.md'), /Live result, \d{4}-\d\d-\d\d:\*\* custom audience `yes`, re-exchange `no`[\s\S]*Conclusion:\*\* OIDC is kept/);
  assert.equal(bench.spikeFiles().filter((name) => /^token-spike-\d{4}-\d\d-\d\d-/.test(name)).length, 1);
  assert.match(bench.printed.join('\n'), /Done\. Live site: https:\/\/emptyenv-demo\.vercel\.app/);
  assert.ok(existsSync(join(bench.root, '.emptyenv', `${bench.stage().account}.json`)), "the owner's commands find the passkey");
});

test('no secret appears in arguments, output, uploads or tracked files', async () => {
  await bench.run();
  const { steps } = bench;
  const secrets = [steps.feeKey!, steps.wallet!, steps.spikeKey!, 'b'.repeat(31), 'eyJ'];
  const args = bench.calls().map((call) => call.args.join(' ')).join('\n');
  const written = ['demo/recorded.json', 'docs/testnet.md', 'docs/token-spike.md'].map((file) => bench.read(file)).join('\n');
  for (const secret of secrets) {
    assert.ok(!args.includes(secret), 'arguments');
    assert.ok(!bench.printed.join('\n').includes(secret), 'output');
    assert.ok(!written.includes(secret), 'files');
  }
  for (const { files } of bench.state().deployments as { files: string[] }[]) {
    assert.deepEqual(files.filter((name) => /\.env|\.emptyenv|\.git/.test(name)), []);
  }
  assert.equal(statSync(join(bench.root, '.emptyenv/deploy/progress.json')).mode & 0o777, 0o600);
});

test('a second run changes nothing, and a changed file is deployed again', async () => {
  await bench.run();
  const [deployments, sent, before] = [bench.state().deployments.length, bench.testnet.sent, bench.read('docs/testnet.md')];
  await bench.run();
  assert.equal(bench.state().deployments.length, deployments);
  assert.equal(bench.testnet.sent, sent);
  assert.equal(bench.read('docs/testnet.md'), before);
  writeFileSync(join(bench.root, 'package.json'), '{}');
  await bench.run();
  assert.equal(bench.state().deployments.length, deployments + 1);
  bench.assertDeployedOnce();
});

test('a test setting in the project stops the deployment', async () => {
  bench.site.onRequest = (path) => {
    if (!path.endsWith('/jwks')) return;
    const current = bench.state();
    current.projects[1].env.DEMO_TOKENS = { value: 'test-issuer' };
    bench.setState(current);
  };
  await bench.stops(bench.run(), /Remove DEMO_TOKENS/);
  assert.equal(bench.state().deployments.length, 1, 'only the spike');
});

test('nothing starts without a sign-in, a team or a yes', async () => {
  bench.setState({ user: undefined });
  await bench.stops(bench.run(), /npx vercel@[\d.]+ login/);
  bench.setState({ user: { ...USER, team: null, teams: [{ slug: 'my-team' }, { slug: 'other' }] } });
  await bench.stops(bench.run(), /--scope <team>/);
  await bench.stops(bench.run({ scope: 'not-mine' }), /not in the Vercel team/);
  bench.setState({ user: USER });
  await bench.stops(bench.run({}, 'no'), /Nothing was created/);
  assert.deepEqual([...new Set(bench.calls().map(({ command }) => command))], ['whoami']);
  assert.equal(bench.testnet.sent, 0);
  assert.equal(existsSync(join(bench.root, '.emptyenv')), false);
});

for (const xlm of [false, true]) {
  test(`the evidence says what was asked${xlm ? ', in test XLM' : ''}`, async () => {
    await bench.run({ testXlm: xlm });
    const token = xlm ? 'test XLM' : 'test USDC';
    const titles = (JSON.parse(bench.read('demo/recorded.json')) as { title: string }[]).map(({ title }) => title);
    assert.equal(titles[0], `The server pays 1 ${token}`);
    assert.equal(titles[3], `A new payment of 0.1 ${token}, asked by a preview deployment`);
    assert.ok(bench.read('docs/testnet.md').includes(`asks for a new payment of 0.1 ${token}`));
  });
}

test('the public address is a domain of the project, not a generated name', async () => {
  await bench.run();
  assert.equal(bench.steps.liveUrl, SITE);
});

test('a later run with another team is refused', async () => {
  await bench.run();
  bench.setState({ user: { ...USER, teams: [{ slug: 'my-team' }, { slug: 'other' }] } });
  await bench.stops(bench.run({ scope: 'other' }), /trusts one team for good/);
});

/** Runs the real command with an `npx` that only notes that it was called. */
function realCommand(args: string[], env: NodeJS.ProcessEnv = {}) {
  const bin = join(bench.folder, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npx'), `#!/bin/sh\ntouch "${bench.folder}/npx-was-called"\n`);
  chmodSync(join(bin, 'npx'), 0o755);
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts/deploy/main.ts'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  assert.equal(existsSync(join(bench.folder, 'npx-was-called')), false);
  return result;
}

test('the real command refuses to run in a test, in CI and without a terminal', () => {
  assert.throws(() => realVercel(), /only runs in a terminal/);
  const { status, stderr } = realCommand([], { NODE_TEST_CONTEXT: '', CI: '' });
  assert.equal(status, 1);
  assert.match(stderr, /only runs in a terminal/);
});

test('the dry run prints every step and starts nothing', () => {
  const { status, stdout } = realCommand(['--dry-run']);
  assert.equal(status, 0);
  for (const step of ['DRY RUN', '8. Write', '--type secret --force', 'protection-bypass', '18 WrongEnvironment']) assert.ok(stdout.includes(step), step);
});
