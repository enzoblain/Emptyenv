import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { vercelSigner } from 'emptyenv';
import { createTestIssuer, type TestIssuer } from 'emptyenv/testing';
import { CliError } from '../../cli/src/failure.ts';
import { testnet as network } from '../../cli/src/network.ts';
import { TestOwner } from '../../cli/src/test-keys.ts';
import type { Passkeys } from '../deploy/account.ts';
import { Progress } from '../deploy/progress.ts';
import { mismatches, publishable, type SpikeReport } from '../deploy/report.ts';
import { deployAll } from '../deploy/steps.ts';
import type { Options } from '../deploy/tools.ts';
import { realVercel, Vercel } from '../deploy/vercel.ts';
import { authorizeTwice, sendUnchecked, type Stage } from '../demo/ledger.ts';
import { USDC } from '../demo/usdc.ts';
import { FakeTestnet } from './fake-testnet.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FAKE = fileURLToPath(new URL('./fake-vercel.js', import.meta.url));
const SITE = 'https://emptyenv-demo.vercel.app';
const USER = { username: 'someone', team: { slug: 'my-team' }, teams: [{ slug: 'my-team' }] };
const UNIT = 10_000_000n;

const GOOD: SpikeReport = {
  customAudience: 'yes',
  reexchange: 'no',
  platformToA: {
    tokenReturned: true,
    signatureValid: true,
    keyBits: 2048,
    lengthBytes: 1200,
    headerNames: ['alg', 'typ', 'kid'],
    claimNames: ['iss', 'aud', 'exp', 'nbf', 'iat', 'project_id', 'environment', 'act'],
    algorithm: 'RS256',
    issuerKind: 'team',
    issuerMatches: true,
    environment: 'production',
    audienceIsArray: false,
    lifetimeSeconds: 7200,
    notBeforeOffsetSeconds: 0,
    timesAreIntegers: true,
    depth: 2,
    hasEscapes: false,
  },
};

let testnet: FakeTestnet;
let folder: string;
let root: string;
let printed: string[];
let issuer: TestIssuer;
let reports: SpikeReport[];
let measured: number;
let created: number;
/** Payments that the fake site authorized, by their sealed form. */
let sealed: Map<string, () => Promise<{ hash?: string | undefined }>>;
let paid: number;
/** Runs before each request to the fake deployments. */
let onRequest: (path: string) => void;
let previewOpen: boolean;
let previewBroken: boolean;
/** Hosts of the previews that were called. */
let asked: string[];
let owner: TestOwner;
let approve: () => void;

const read = (file: string) => readFileSync(join(root, file), 'utf8');
const state = () => JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8'));
const setState = (change: object) => writeFileSync(join(folder, 'state.json'), JSON.stringify({ ...state(), ...change }));
/**
 * Calls of the fake CLI so far. A test may read them while the CLI runs: the
 * file then exists before its first line, and only a line that ends is whole.
 */
const calls = () =>
  existsSync(join(folder, 'calls.jsonl'))
    ? readFileSync(join(folder, 'calls.jsonl'), 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as { command: string; args: string[]; input: string })
    : [];
const project = (name: string) => state().projects.find((one: { name: string }) => one.name === name);
const progress = () => new Progress(join(root, '.emptyenv/deploy'));

const passkeys: Passkeys = {
  create: async () => {
    created += 1;
    return { publicKey: owner.publicKey, credentialId: 'credential' };
  },
  owner: () => ({
    publicKey: owner.publicKey,
    approve: (hash, request) => {
      approve();
      return owner.approve(hash, request);
    },
  }),
  close: async () => {},
};

function stage(): Stage & { recipient: string } {
  const { env } = project('emptyenv-demo');
  return {
    network: network(),
    account: env.EMPTYENV_ACCOUNT_ID.value,
    recipient: env.DEMO_RECIPIENT.value,
    feeKey: Keypair.fromSecret(env.FEE_PAYER_SECRET_KEY.value),
    token: (progress().steps.token === 'XLM' ? Asset.native() : USDC).contractId(network().networkPassphrase),
  };
}

const signer = (environment: string) => vercelSigner({ account: stage().account, tokenSource: issuer.tokenSource({ environment }) });

/** The site looks for a transaction again when its answer was lost. */
const insist = <T>(send: () => Promise<T>): Promise<T> => send().catch(send);

/** What Vercel would serve for each address. Payments really happen, on the testnet in memory. */
const web: typeof fetch = async (address, init = {}) => {
  const url = new URL(String(address));
  const headers = new Headers(init.headers);
  onRequest(url.pathname);
  if (url.pathname.endsWith('/jwks')) return Response.json(issuer.keySet());
  if (url.pathname === '/api/token-spike') {
    assert.equal(url.host, 'emptyenv-token-spike.vercel.app');
    assert.equal(headers.get('authorization'), `Bearer ${project('emptyenv-token-spike').env.SPIKE_ACCESS_KEY.value}`);
    assert.equal(headers.get('x-expected-issuer'), 'https://oidc.vercel.com/my-team');
    measured += 1;
    return Response.json(reports[Math.min(measured, reports.length) - 1]);
  }
  if (url.origin !== SITE) {
    const secret = headers.get('x-vercel-protection-bypass') ?? '';
    asked.push(url.host);
    if (previewBroken) return Response.json({ problem: { code: 'setup', message: 'a variable is missing' } }, { status: 503 });
    if (!previewOpen || !(secret in project('emptyenv-demo').bypass)) return new Response('sign in', { status: 401 });
    assert.equal(url.pathname, '/api/attack/preview');
    const { good: _, bad, resources } = await authorizeTwice(stage(), stage().recipient, UNIT / 10n, signer('production'), signer('preview'));
    const { result, hash } = await insist(sendUnchecked(stage(), bad, resources));
    return Response.json({ checks: [{ actual: result, evidence: { transaction: hash } }] });
  }
  const { account, recipient } = stage();
  switch (url.pathname) {
    case '/':
      return new Response(`Identity tokens are issued by Vercel to this deployment. ${read('demo/recorded.json')}`);
    case '/api/status':
      return Response.json({ account, recipient, issuer: 'https://oidc.vercel.com/my-team' });
    case '/api/environment':
      return Response.json({ own: [{ name: 'EMPTYENV_ACCOUNT_ID' }], others: ['PATH'] });
    case '/api/payment': {
      const id = `sealed-${sealed.size}`;
      const { good, resources } = await authorizeTwice(stage(), recipient, UNIT, signer('production'), signer('production'));
      const send = sendUnchecked(stage(), good, resources);
      let result: { hash?: string | undefined } | undefined;
      sealed.set(id, async () => {
        if (!result) {
          result = await insist(send);
          paid += 1;
        }
        return result;
      });
      return Response.json({ payment: id });
    }
    case '/api/payment/send': {
      const { hash } = await sealed.get(String(init.body))!();
      onRequest('sent');
      return Response.json({ checks: [{ actual: 'accepted', evidence: { transaction: hash } }] });
    }
  }
  return new Response(null, { status: 404 });
};

function run(options: Options = {}, answer = 'yes', interrupted?: Promise<unknown>): Promise<void> {
  const vercel = new Vercel([process.execPath, FAKE]);
  return deployAll(
    { vercel, network: network(), fetch: web, passkeys, ask: async () => answer, say: (line) => printed.push(line), root },
    progress(),
    options,
    interrupted,
  );
}

const stops = (work: Promise<void>, message: RegExp) =>
  assert.rejects(work, (error: Error) => {
    printed.push(error.message);
    assert.match(error.message, message);
    return true;
  });

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'emptyenv-fake-vercel-'));
  root = join(folder, 'repository');
  // A small repository with the files that the command reads and writes.
  for (const file of ['package.json', 'demo/recorded.json', 'demo/vercel.json', 'docs/testnet.md', 'docs/token-spike.md', 'spike/package.json', 'contracts/emptyenv_account.wasm']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(ROOT, file), join(root, file));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  execFileSync('git', ['init', '--quiet'], { cwd: root, env });
  execFileSync('git', ['add', '.'], { cwd: root, env });
  writeFileSync(join(root, 'demo/.env'), 'SECRET=not-tracked');

  process.env.FAKE_VERCEL = folder;
  // Must not reach the CLI: they could point it at another project.
  process.env.VERCEL_TOKEN = 'token-of-the-user';
  process.env.VERCEL_PROJECT_ID = 'prj_other';
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ user: USER, projects: [], deployments: [] }));

  testnet = new FakeTestnet();
  testnet.wasm = readFileSync(join(root, 'contracts/emptyenv_account.wasm'));
  testnet.sellsUsdc = true;
  testnet.install();
  issuer = createTestIssuer({ projectId: 'prj_site', announce: () => {} });
  owner = new TestOwner(undefined, () => {});
  reports = [GOOD];
  [measured, created, paid] = [0, 0, 0];
  sealed = new Map();
  onRequest = () => {};
  approve = () => {};
  previewOpen = true;
  previewBroken = false;
  asked = [];
  printed = [];
  mock.method(console, 'error', (line: string) => printed.push(line));
  // Every pause ends at once.
  mock.method(globalThis, 'setTimeout', (callback: () => void) => setImmediate(callback));
});

afterEach(() => {
  mock.restoreAll();
  for (const name of ['FAKE_VERCEL', 'VERCEL_TOKEN', 'VERCEL_PROJECT_ID']) delete process.env[name];
  rmSync(folder, { recursive: true, force: true });
});

const spikeFiles = () => readdirSync(join(root, 'docs')).filter((name) => /^token-spike-.*\.json$/.test(name)).sort();
/** Results are named to the second. */
const nextSecond = async () => {
  for (const start = Math.floor(Date.now() / 1000); Math.floor(Date.now() / 1000) === start; ) await new Promise(setImmediate);
};

/** The state after a complete deployment, however many runs it took. */
function assertDeployedOnce(): void {
  assert.deepEqual(state().projects.map(({ name }: { name: string }) => name), ['emptyenv-token-spike', 'emptyenv-demo']);
  assert.equal(testnet.deployed, 1, 'one account');
  assert.equal(created, 1, 'one passkey');
  assert.equal(paid, 1, 'one payment');
  assert.deepEqual(project('emptyenv-demo').bypass, {}, 'no access to previews is left open');
  const recorded = JSON.parse(read('demo/recorded.json')) as { step: string; tokens: string; result: string; transaction: string; at: string }[];
  assert.deepEqual(recorded.map(({ step, tokens }) => [step, tokens]), [['pay', 'Vercel'], ['steal', 'test issuer'], ['replay', 'test issuer'], ['preview', 'Vercel']]);
  assert.equal(recorded[3]!.result, 'refused, 18 WrongEnvironment');
  for (const { transaction, at } of recorded) {
    const line = read('docs/testnet.md').split('\n').find((text) => text.includes(transaction));
    assert.ok(line?.includes(at.slice(11, 19)), transaction);
  }
}

test('one run deploys everything, checks it and records the evidence', async () => {
  await run();
  assertDeployedOnce();
  assert.deepEqual(
    state().deployments.map(({ project: name, target }: { project: string; target: string }) => [name, target]),
    [['emptyenv-token-spike', 'production'], ['emptyenv-demo', 'production'], ['emptyenv-demo', 'preview'], ['emptyenv-demo', 'production']],
  );
  const site = project('emptyenv-demo');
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
  assert.match(read('docs/token-spike.md'), /Live result, \d{4}-\d\d-\d\d:\*\* custom audience `yes`, re-exchange `no`[\s\S]*Conclusion:\*\* OIDC is kept/);
  assert.equal(readdirSync(join(root, 'docs')).filter((name) => /^token-spike-\d{4}-\d\d-\d\d-.*\.json$/.test(name)).length, 1);
  assert.match(printed.join('\n'), /Done\. Live site: https:\/\/emptyenv-demo\.vercel\.app/);
  assert.ok(existsSync(join(root, '.emptyenv', `${stage().account}.json`)), "the owner's commands find the passkey");
});

test('no secret appears in arguments, output, uploads or tracked files', async () => {
  await run();
  const { steps } = progress();
  const secrets = [steps.feeKey!, steps.wallet!, steps.spikeKey!, 'b'.repeat(31), 'eyJ'];
  const args = calls().map((call) => call.args.join(' ')).join('\n');
  const written = ['demo/recorded.json', 'docs/testnet.md', 'docs/token-spike.md'].map(read).join('\n');
  for (const secret of secrets) {
    assert.ok(!args.includes(secret), 'arguments');
    assert.ok(!printed.join('\n').includes(secret), 'output');
    assert.ok(!written.includes(secret), 'files');
  }
  for (const { files } of state().deployments as { files: string[] }[]) {
    assert.deepEqual(files.filter((name) => /\.env|\.emptyenv|\.git/.test(name)), []);
  }
  assert.equal(statSync(join(root, '.emptyenv/deploy/progress.json')).mode & 0o777, 0o600);
});

test('a second run changes nothing, and a changed file is deployed again', async () => {
  await run();
  const [deployments, sent, before] = [state().deployments.length, testnet.sent, read('docs/testnet.md')];
  await run();
  assert.equal(state().deployments.length, deployments);
  assert.equal(testnet.sent, sent);
  assert.equal(read('docs/testnet.md'), before);
  writeFileSync(join(root, 'package.json'), '{}');
  await run();
  assert.equal(state().deployments.length, deployments + 1);
  assertDeployedOnce();
});

for (const [reexchange, runs] of [['yes', 1], ['inconclusive', 3]] as const) {
  test(`a re-exchange that is "${reexchange}" stops before any account or site`, async () => {
    reports = [{ ...GOOD, reexchange }];
    await stops(run(), /STOP[\s\S]*Vercel KMS[\s\S]*No account and no site[\s\S]*project delete emptyenv-token-spike/);
    assert.equal(measured, runs);
    assert.equal(testnet.sent, 0);
    assert.equal(project('emptyenv-demo'), undefined);
    assert.match(read('docs/token-spike.md'), /use Vercel KMS/);
  });
}

test('an inconclusive run followed by a "no" goes on', async () => {
  reports = [{ ...GOOD, reexchange: 'inconclusive' }, GOOD];
  await run();
  assertDeployedOnce();
});

test('a token that the contract cannot read stops with the exact difference', async () => {
  reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000, claimNames: ['iss', 'aud', 'exp', 'project_id', 'environment'] } }];
  await stops(run(), /missing claims: nbf[\s\S]*5000 bytes; the contract accepts 4096/);
  assert.equal(testnet.sent, 0);
});

test('each requirement of the contract is checked', () => {
  assert.deepEqual(mismatches(GOOD), []);
  const wrong: Partial<SpikeReport['platformToA']>[] = [
    { audienceIsArray: true }, { lengthBytes: 4097 }, { issuerMatches: false }, { issuerKind: 'global' }, { algorithm: 'ES256' },
    { keyBits: 4096 }, { headerNames: ['alg'] }, { headerNames: ['alg', 'kid', 'crit'] }, { environment: 'preview' },
    { timesAreIntegers: false }, { lifetimeSeconds: 86_401 }, { lifetimeSeconds: null }, { notBeforeOffsetSeconds: 61 },
    { notBeforeOffsetSeconds: null }, { depth: 9 }, { hasEscapes: true }, { claimNames: ['aud'] },
  ];
  for (const change of wrong) {
    assert.equal(mismatches({ ...GOOD, platformToA: { ...GOOD.platformToA, ...change } }).length, 1, JSON.stringify(change));
  }
});

test('a report that holds a token or the team is not written', () => {
  for (const value of ['eyJhbGciOi', 'x'.repeat(65), 'my-team', 'https://oidc.vercel.com/my-team']) {
    assert.throws(() => publishable({ ...GOOD, platformToA: { algorithm: value } }, 'my-team'), CliError);
  }
});

for (const command of ['api', 'env add', 'env list', 'deploy']) {
  test(`a failure of "vercel ${command}" is explained without the secret, and the next run continues`, async () => {
    await run().catch(() => {});
    // Start over with only the account done, so that every later step is met.
    rmSync(join(root, '.emptyenv'), { recursive: true });
    setState({ projects: [], fails: command });
    [created, paid] = [0, 0];
    testnet.deployed = 0;
    await stops(run(), /command failed[\s\S]*vercel/);
    const { spikeKey, feeKey } = progress().steps;
    for (const secret of [spikeKey, feeKey]) assert.ok(!secret || !printed.join('\n').includes(secret));
    setState({ fails: undefined });
    await run();
    assertDeployedOnce();
  });
}

test('a project whose creation had no answer is found again, not made twice', async () => {
  setState({ losesCreation: true });
  await stops(run(), /socket closed/);
  await run();
  assertDeployedOnce();
});

test('a project of the same name made by someone else is left alone', async () => {
  setState({ projects: [{ id: 'prj_theirs', name: 'emptyenv-token-spike', createdAt: 1, env: {}, bypass: {} }] });
  await stops(run(), /did not create/);
  assert.deepEqual(state().projects[0].env, {});
  assert.equal(state().deployments.length, 0);
});

test('a rejected passkey stops before the money, and the next run asks again', async () => {
  approve = () => {
    throw new CliError('Rejected on the passkey page. Nothing was changed.');
  };
  await stops(run(), /Rejected/);
  assert.equal(progress().steps.funded, undefined);
  approve = () => {};
  await run();
  assertDeployedOnce();
});

test('transactions whose answer was lost are not sent twice', async () => {
  testnet.losesAnswers = true;
  await run();
  assertDeployedOnce();
});

test('a payment whose answer was lost is sent again in its sealed form', async () => {
  let lost = 0;
  onRequest = (path) => {
    if (path === 'sent') {
      lost += 1;
      throw new Error('socket closed');
    }
  };
  await stops(run(), /payment\/send of the site did not work/);
  assert.ok(lost > 1);
  assert.equal(paid, 1);
  onRequest = () => {};
  await run();
  assertDeployedOnce();
});

test('without a seller of USDC it stops, unless test XLM is accepted', async () => {
  testnet.sellsUsdc = false;
  await stops(run(), /--test-xlm/);
  assert.equal(testnet.deployed, 0);
  await run({ testXlm: true });
  assertDeployedOnce();
});

test('a preview that cannot be reached leaves one step by hand, whose transaction is checked', async () => {
  previewOpen = false;
  await stops(run(), /--preview-transaction <hash>/);
  assert.deepEqual(project('emptyenv-demo').bypass, {}, 'the temporary access is revoked');
  const { payment } = progress().steps;
  await stops(run({ previewTransaction: payment!.transaction }), /is not a payment refused, 18/);
  const { bad, resources } = await authorizeTwice(stage(), stage().recipient, UNIT / 10n, signer('production'), signer('preview'));
  const { hash } = await sendUnchecked(stage(), bad, resources)();
  await run({ previewTransaction: hash });
  assertDeployedOnce();
});

test('a test setting in the project stops the deployment', async () => {
  onRequest = (path) => {
    if (!path.endsWith('/jwks')) return;
    const current = state();
    current.projects[1].env.DEMO_TOKENS = { value: 'test-issuer' };
    setState(current);
  };
  await stops(run(), /Remove DEMO_TOKENS/);
  assert.equal(state().deployments.length, 1, 'only the spike');
});

test('nothing starts without a sign-in, a team or a yes', async () => {
  setState({ user: undefined });
  await stops(run(), /npx vercel login/);
  setState({ user: { ...USER, team: null, teams: [{ slug: 'my-team' }, { slug: 'other' }] } });
  await stops(run(), /--scope <team>/);
  await stops(run({ scope: 'not-mine' }), /not in the Vercel team/);
  setState({ user: USER });
  await stops(run({}, 'no'), /Nothing was created/);
  assert.deepEqual([...new Set(calls().map(({ command }) => command))], ['whoami']);
  assert.equal(testnet.sent, 0);
  assert.equal(existsSync(join(root, '.emptyenv')), false);
});

test('a stop is remembered: a plain rerun reports it again and measures nothing', async () => {
  const problem = { ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000 } };
  for (const [report, runs, reason] of [
    [{ ...GOOD, reexchange: 'yes' }, 1, /STOP[\s\S]*Vercel KMS/],
    [{ ...GOOD, reexchange: 'inconclusive' }, 3, /STOP[\s\S]*Vercel KMS/],
    [problem, 1, /STOP[\s\S]*5000 bytes/],
  ] as [SpikeReport, number, RegExp][]) {
    rmSync(join(root, '.emptyenv'), { recursive: true, force: true });
    for (const name of spikeFiles()) rmSync(join(root, 'docs', name));
    setState({ projects: [] });
    measured = 0;
    reports = [...Array<SpikeReport>(runs).fill(report), GOOD];
    await stops(run(), reason);
    const before = [read('docs/token-spike.md'), ...spikeFiles().map((name) => read(`docs/${name}`))];
    await stops(run(), reason);
    // Even if the keys of the run were deleted: the evidence is in docs/ too.
    rmSync(join(root, '.emptyenv'), { recursive: true });
    await stops(run(), reason);
    assert.equal(measured, runs);
    assert.deepEqual([read('docs/token-spike.md'), ...spikeFiles().map((name) => read(`docs/${name}`))], before);
    assert.equal(testnet.sent, 0);
  }
});

test('measuring again keeps the earlier result, and a "yes" stays a stop', async () => {
  reports = [{ ...GOOD, reexchange: 'yes' }, GOOD];
  await stops(run(), /STOP/);
  const [first] = spikeFiles();
  const evidence = read(`docs/${first}`);
  await nextSecond();
  await stops(run({ measureAgain: true }), /STOP[\s\S]*Vercel KMS/);
  assert.equal(measured, 2);
  assert.equal(spikeFiles().length, 2);
  assert.equal(read(`docs/${first}`), evidence);
  assert.match(read('docs/token-spike.md'), /re-exchange `yes`[\s\S]*re-exchange `no`[\s\S]*OIDC is out/);
  // The state alone is enough as well.
  for (const name of spikeFiles()) rmSync(join(root, 'docs', name));
  await stops(run(), /STOP[\s\S]*Vercel KMS/);
  assert.equal(testnet.sent, 0);
});

test('measuring again can lift a stop that was not a "yes"', async () => {
  reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000 } }, GOOD];
  await stops(run(), /5000 bytes/);
  await nextSecond();
  await run({ measureAgain: true });
  assertDeployedOnce();
});

test('an interruption between inconclusive runs does not give more tries', async () => {
  reports = [{ ...GOOD, reexchange: 'inconclusive' }];
  onRequest = (path) => {
    if (path === '/api/token-spike' && measured === 2) throw new Error('socket closed');
  };
  await stops(run(), /did not report/);
  onRequest = () => {};
  await stops(run(), /STOP/);
  assert.equal(measured, 3);
});

test('the spike project can be deleted as advised, after a stop or after a pass', async () => {
  const without = () => setState({ projects: state().projects.filter(({ name }: { name: string }) => name !== 'emptyenv-token-spike') });
  reports = [{ ...GOOD, platformToA: { ...GOOD.platformToA, lengthBytes: 5000 } }, GOOD];
  await stops(run(), /project delete/);
  without();
  await stops(run(), /5000 bytes/);
  await nextSecond();
  await run({ measureAgain: true });
  without();
  await run();
  assert.equal(testnet.deployed, 1);
  assert.equal(paid, 1);
});

const bypasses = () => Object.keys(project('emptyenv-demo').bypass).length;
const BY_HAND = /may remain[\s\S]*Protection Bypass for Automation, "emptyenv deploy, temporary"/;
const last = () => progress().steps;

test('an access whose creation had no answer is revoked', async () => {
  setState({ losesAccess: true });
  await stops(run(), /socket closed/);
  assert.equal(bypasses(), 0);
  await run();
  assertDeployedOnce();
});

test('a failed revocation is never followed by "Done", also after the step by hand', async () => {
  setState({ fails: '"revoke"' });
  await stops(run(), BY_HAND);
  assert.equal(bypasses(), 1);
  await stops(run(), BY_HAND);
  const { bad, resources } = await authorizeTwice(stage(), stage().recipient, UNIT / 10n, signer('production'), signer('preview'));
  const { hash } = await sendUnchecked(stage(), bad, resources)();
  await stops(run({ previewTransaction: hash }), BY_HAND);
  assert.doesNotMatch(printed.join('\n'), /Done\./);
  setState({ fails: undefined });
  await run({ previewTransaction: hash });
  assertDeployedOnce();
});

test('an access left by any earlier run is revoked by the next one', async () => {
  await run();
  const current = state();
  current.projects[1].bypass = { left: { note: 'emptyenv deploy, temporary' }, theirs: { note: 'CI of someone' } };
  setState(current);
  await run();
  assert.deepEqual(Object.keys(project('emptyenv-demo').bypass), ['theirs']);
});

test('Ctrl+C while the preview pays revokes the access, and the next run continues', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  let open = 0;
  onRequest = (path) => {
    if (path !== '/api/attack/preview') return;
    open = bypasses();
    resolve();
  };
  await stops(run({}, 'yes', promise), /Interrupted/);
  assert.equal(open, 1, 'it was open at that moment');
  assert.equal(bypasses(), 0);
  onRequest = () => {};
  await run();
  assert.equal(testnet.deployed, 1);
  assert.equal(bypasses(), 0);
});

test('Ctrl+C ends a deployment that is running', async () => {
  setState({ hangs: true });
  const deploying = async () => {
    while (!calls().some(({ command }) => command === 'deploy')) await new Promise(setImmediate);
  };
  const start = Date.now();
  await stops(run({}, 'yes', deploying()), /Interrupted/);
  assert.ok(Date.now() - start < 30_000);
});

test('signed out with an access still open, it says where to remove it', async () => {
  setState({ fails: '"revoke"' });
  await stops(run(), BY_HAND);
  printed = [];
  setState({ user: undefined });
  await stops(run(), /npx vercel login/);
  assert.match(printed.join('\n'), BY_HAND);
});

for (const xlm of [false, true]) {
  test(`the evidence says what was asked${xlm ? ', in test XLM' : ''}`, async () => {
    await run({ testXlm: xlm });
    const token = xlm ? 'test XLM' : 'test USDC';
    const titles = (JSON.parse(read('demo/recorded.json')) as { title: string }[]).map(({ title }) => title);
    assert.equal(titles[0], `The server pays 1 ${token}`);
    assert.equal(titles[3], `A new payment of 0.1 ${token}, asked by a preview deployment`);
    assert.ok(read('docs/testnet.md').includes(`asks for a new payment of 0.1 ${token}`));
  });
}

test('the public address is a domain of the project, not a generated name', async () => {
  await run();
  assert.equal(last().liveUrl, SITE);
});

test('a preview that failed is replaced by a new one', async () => {
  previewBroken = true;
  await stops(run(), /a variable is missing/);
  previewBroken = false;
  await run();
  assertDeployedOnce();
  assert.equal(new Set(asked).size, 2);
});

for (const command of ['api', 'env add', 'env list', 'deploy']) {
  test(`a sign-in lost before "vercel ${command}" stops with the command to run, and starts none`, async () => {
    setState({ signsOutAt: command });
    await stops(run(), /You are not signed in to Vercel\. Sign in with: npx vercel login/);
    assert.equal(existsSync(join(folder, 'sign-in-started')), false);
  });
}

test('a later run with another team is refused', async () => {
  await run();
  setState({ user: { ...USER, teams: [{ slug: 'my-team' }, { slug: 'other' }] } });
  await stops(run({ scope: 'other' }), /trusts one team for good/);
});

/** Runs the real command with an `npx` that only notes that it was called. */
function realCommand(args: string[], env: NodeJS.ProcessEnv = {}) {
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npx'), `#!/bin/sh\ntouch "${folder}/npx-was-called"\n`);
  chmodSync(join(bin, 'npx'), 0o755);
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts/deploy/main.ts'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  assert.equal(existsSync(join(folder, 'npx-was-called')), false);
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
