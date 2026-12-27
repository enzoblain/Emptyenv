/** The `create` command, from its options to the check of the owner. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Asset, hash, Keypair, Networks } from '@stellar/stellar-sdk';
import { toHex } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import { CONTRACT_CODE } from '../src/deployment.ts';
import { CliError } from '../src/failure.ts';
import type { Request } from '../src/owner.ts';
import type { PasskeyPage } from '../src/passkey.ts';
import { Store } from '../src/store.ts';
import { TestOwner } from '../src/test-keys.ts';
import { type Bench, run, startBench, stopBench } from './bench.ts';
import { ACCOUNT, type FakeTestnet, outage, TOKEN } from './fake-testnet.ts';

const [ALICE, BOB] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const BY_TEST_KEYS = ['--test-issuer', '--owner', 'test'];

let bench: Bench;
let network: FakeTestnet;

beforeEach(() => {
  bench = startBench();
  network = bench.network;
});
afterEach(() => stopBench(bench));

const create = (...args: string[]) =>
  run(['create', '--project', 'prj_new', '--cap', '5', '--recipient', ALICE, ...args], bench.store);
const output = () => bench.printed.join('\n');

/** What the constructor of the only account created received. */
function settings() {
  assert.equal(network.created.length, 1);
  const [owner, token, cap, recipients, verifier] = network.created[0]!.args as [
    Uint8Array,
    string,
    bigint,
    string[],
    { issuer: string; key_delay: bigint; project_id: string; keys: { kid: string; modulus: Uint8Array }[] },
  ];
  return { owner, token, cap, recipients, verifier };
}

test('create: the account gets the settings that were asked for', async () => {
  network.decimals = 6;
  assert.equal(await create('--recipient', BOB, '--recipient', ALICE, '--key-delay', '48', ...BY_TEST_KEYS), network.account);

  const { owner, token, cap, recipients, verifier } = settings();
  assert.deepEqual(new Uint8Array(owner), new TestOwner(process.env.EMPTYENV_TEST_OWNER_KEY).publicKey);
  assert.equal(token, TOKEN);
  assert.equal(cap, 5_000_000n);
  assert.deepEqual(recipients, [ALICE, BOB], 'each once');
  assert.equal(verifier.project_id, 'prj_new');
  assert.equal(verifier.key_delay, 172_800n, '48 hours, in seconds');
  const issuer = createTestIssuer({ projectId: 'prj_new', key: process.env.EMPTYENV_TEST_ISSUER_KEY! });
  assert.equal(verifier.issuer, issuer.issuer);
  assert.deepEqual(
    verifier.keys.map(({ kid, modulus }) => [kid, Buffer.from(modulus).toString('base64url')]),
    issuer.keySet().keys.map(({ kid, n }) => [kid, n]),
  );
  assert.equal(network.created[0]!.code, CONTRACT_CODE);

  assert.deepEqual(bench.store.account(network.account), { owner: 'test' });
  assert.match(output(), new RegExp(`Account: +${network.account}`));
  assert.match(output(), new RegExp(`Deployment: +https://stellar\\.expert/explorer/testnet/tx/${[...network.made.keys()][0]}`));
  assert.match(output(), new RegExp(`EMPTYENV_ACCOUNT_ID=${network.account}`));
});

test('create: the owner is checked by a simulation, never by a transaction', async () => {
  const approve = mock.method(TestOwner.prototype, 'approve');
  await create(...BY_TEST_KEYS);
  // Harmless even if someone sent it: a new account is not paused.
  assert.deepEqual(network.tried, [{ contract: network.account, functionName: 'set_paused', args: [false] }]);
  assert.equal(network.sent, 1, 'the creation only');
  assert.equal(approve.mock.callCount(), 1);
  const request = approve.mock.calls[0]!.arguments[1] as Request;
  assert.match(request.details.find(([label]) => label === 'Note')?.[1] ?? '', /tested, not sent/);
  assert.match(output(), /Owner: +checked/);
});

test('create: a new key waits a day by default', async () => {
  await create(...BY_TEST_KEYS);
  assert.equal(settings().verifier.key_delay, 86_400n);
});

test('create: the keys made for one account serve the next one', async () => {
  await create(...BY_TEST_KEYS);
  const first = settings();
  network.created = [];
  await create(...BY_TEST_KEYS);
  assert.deepEqual(settings().owner, first.owner);
  assert.deepEqual(settings().verifier.keys, first.verifier.keys);
});

test('create: a later command finds the saved keys by itself', async () => {
  await create(...BY_TEST_KEYS);
  delete process.env.EMPTYENV_TEST_OWNER_KEY;
  await run(['pause', '--account', network.account], new Store(bench.folder));
  assert.deepEqual(network.calls.map(({ functionName }) => functionName), ['set_paused']);
});

test('create: --token and --wasm choose the token and the code', async () => {
  const wasm = Buffer.from('another contract');
  const file = join(bench.folder, 'contract.wasm');
  writeFileSync(file, wasm);
  network.token = new Asset('USDC', BOB).contractId(Networks.TESTNET);
  await create('--token', `USDC:${BOB}`, '--wasm', file, ...BY_TEST_KEYS);
  assert.equal(settings().token, network.token);
  assert.deepEqual(network.uploaded.map((code) => Buffer.from(code)), [readFileSync(file)]);
  assert.equal(network.created[0]!.code, toHex(hash(wasm)));
});

test('create: --team trusts the keys that Vercel publishes for that team', async () => {
  const n = Buffer.alloc(256, 0xff).toString('base64url');
  const download = mock.method(globalThis, 'fetch', async () =>
    Response.json({ keys: [{ kid: 'vercel', kty: 'RSA', alg: 'RS256', e: 'AQAB', n }] }),
  );
  await create('--team', 'my-team', '--owner', 'test');
  const { verifier } = settings();
  assert.equal(String((download.mock.calls[0]!.arguments as unknown[])[0]), 'https://oidc.vercel.com/my-team/.well-known/jwks');
  assert.equal(verifier.issuer, 'https://oidc.vercel.com/my-team');
  assert.deepEqual(verifier.keys.map(({ kid }) => kid), ['vercel']);
  assert.match(output(), /Check that this is your team/);
});

/** A page whose owner always agrees. `onStep` receives the name or the passkey asked for. */
const pageOf = (passkey: TestOwner, onStep: (step?: string) => void) =>
  ({
    create: async (name: string) => {
      onStep(name);
      return { publicKey: passkey.publicKey, credentialId: 'abc' };
    },
    approve: async (callHash: Uint8Array, request: Request, credentialId?: string) => {
      onStep(credentialId);
      return passkey.approve(callHash, request);
    },
    close: async () => {},
  }) as unknown as PasskeyPage;

test('create: a passkey owns the account by default, and is remembered', async () => {
  const passkey = new TestOwner();
  const asked: (string | undefined)[] = [];
  const page = pageOf(passkey, (step) => asked.push(step));
  await run(['create', '--project', 'prj_new', '--cap', '5', '--recipient', ALICE, '--test-issuer'], bench.store, page);
  assert.deepEqual(asked, ['Emptyenv prj_new', 'abc'], 'created, then checked');
  assert.deepEqual(new Uint8Array(settings().owner), passkey.publicKey);
  assert.deepEqual(bench.store.account(network.account), { owner: 'passkey', credentialId: 'abc' });
});

const DIFFERENCES: Record<string, (account: FakeTestnet) => void> = {
  owner: (account) => (account.owner = new Uint8Array(65).fill(4)),
  token: (account) => (account.token = new Asset('USDC', BOB).contractId(Networks.TESTNET)),
  'daily cap': (account) => (account.dailyCap += 1n),
  'paused state': (account) => (account.paused = true),
  issuer: (account) => (account.identity = ['https://issuer.invalid', 'prj_new']),
  project: (account) => (account.identity = [account.identity[0]!, 'prj_other']),
  'missing recipient': (account) => account.recipients.delete(ALICE),
  'missing issuer key': (account) => account.keys.clear(),
  'modulus of an issuer key': (account) => {
    for (const kid of account.keys.keys()) account.keys.set(kid, new Uint8Array(256));
  },
};

for (const [what, change] of Object.entries(DIFFERENCES)) {
  test(`create: an account is not to be used if this differs: ${what}`, async () => {
    network.onCreate = () => change(network);
    await assert.rejects(create(...BY_TEST_KEYS), /does not have the requested settings\. Do not send money to it\.$/);
    assert.deepEqual(network.tried, []);
    assert.doesNotMatch(output(), /EMPTYENV_ACCOUNT_ID=/);
  });
}

test('create: an account that refuses its owner must receive no money', async () => {
  network.refusesOwner = true;
  await assert.rejects(create(...BY_TEST_KEYS), ({ message }: Error) =>
    message.includes(`Do not send money to ${network.account} yet`),
  );
  assert.doesNotMatch(output(), /Owner: +checked|EMPTYENV_ACCOUNT_ID=/);
  assert.equal(network.sent, 1);
});

/** Creates an account with a passkey, and returns why it stopped. */
async function stopped(onStep: (step?: string) => void = () => {}): Promise<{ message: string; page: PasskeyPage }> {
  const page = pageOf(new TestOwner(), onStep);
  const args = ['create', '--project', 'prj_new', '--cap', '5', '--recipient', ALICE, '--test-issuer'];
  try {
    await run(args, bench.store, page);
  } catch (error) {
    assert.ok(error instanceof CliError, 'explained, not "Unexpected error"');
    return { message: error.message, page };
  }
  return assert.fail('the creation did not stop');
}

const SAVED = { owner: 'passkey', credentialId: 'abc' } as const;

test('create: a network lost after the creation leaves an account that can be used', async () => {
  network.onCreate = () => (network.offline = true);
  const { message, page } = await stopped();
  const { account } = network;
  assert.notEqual(account, ACCOUNT);
  assert.match(output(), new RegExp(`Account: +${account}`));
  assert.match(message, /did not answer while reading rules .*socket closed/);
  assert.match(message, new RegExp(`Do not send money to ${account} yet: it was created, but its settings could not be checked`));
  assert.deepEqual(bench.store.account(account), SAVED);

  // The commands that the message gives, once the network is back.
  network.offline = false;
  const commands = [...message.matchAll(/npm run emptyenv -- (.+)/g)].map(([, command]) => command!.split(' '));
  assert.deepEqual(commands.map(([name]) => name), ['status', 'resume']);
  assert.ok(commands[0]!.join(' ').endsWith(` --recipient ${ALICE}`));
  for (const command of commands) await run(command, new Store(bench.folder), page);
  assert.match(output(), new RegExp(`^Recipient: +${ALICE}, allowed: yes$`, 'm'));
  assert.equal(network.created.length, 1);
  assert.deepEqual(network.calls, [{ contract: account, functionName: 'set_paused', args: [false] }]);
});

test('create: a network lost before the owner is checked is told apart from a refusal', async () => {
  const { message } = await stopped((step) => {
    if (step === 'abc') outage();
  });
  assert.match(message, /it was created, but its owner could not be checked/);
  assert.deepEqual(bench.store.account(network.account), SAVED);
});

for (const [what, drop] of [['was made', false], ['was lost', true]] as const) {
  test(`create: without an answer, nobody knows that the account ${what}`, async () => {
    network.drop = drop;
    let saved = '';
    network.onSend = () => (saved = output());
    network.beforeAnswer = outage;
    const { message } = await stopped();
    const [, account] = /the account is (C\w{55})\./.exec(message)!;
    if (!drop) assert.equal(account, network.account);
    assert.match(saved, new RegExp(`Creating account ${account}`), 'said before the wait');
    assert.match(message, /it may have been made[\s\S]*If it was made/);
    assert.doesNotMatch(message, /it was created|No account was created/);
    assert.deepEqual(bench.store.account(account!), SAVED);
  });
}

for (const [what, trouble] of [
  ['a network lost before the transaction', { offline: true }],
  ['a transaction that is refused', { refusal: 'TRY_AGAIN_LATER' }],
  ['a transaction that fails', { fails: true }],
  ['a transaction that is never included', { drop: true }],
] as const) {
  test(`create: ${what} leaves no account, and says so`, async () => {
    const { message } = await stopped(() => Object.assign(network, trouble));
    assert.match(message, /No account was created\. The new passkey controls nothing/);
    assert.deepEqual(readdirSync(bench.folder).filter((file) => file.endsWith('.json')), []);
    assert.deepEqual(network.created, []);
  });
}
