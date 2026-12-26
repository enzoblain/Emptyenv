import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { Asset, Keypair, Networks, scValToNative } from '@stellar/stellar-sdk';
import { constructorArgs } from '../src/deployment.ts';
import { fetchSigningKeys, readKeySet, vercelIssuer } from '../src/issuer.ts';
import { run } from '../src/main.ts';
import { formatAmount, parseAmount, recipientAddress, tokenAddress } from '../src/network.ts';
import { isApprovedBy, ownerProof, signatureFromDer } from '../src/owner.ts';
import { Store } from '../src/store.ts';
import { TestOwner } from '../src/test-keys.ts';
import { startBench, stopBench } from './fake-testnet.ts';

const RECIPIENT = Keypair.random().publicKey();
const KEY = { kid: 'k', kty: 'RSA', alg: 'RS256', e: 'AQAB', n: Buffer.alloc(256, 0xff).toString('base64url') };

test('amounts convert both ways without rounding', () => {
  for (const [text, units] of [['5', 50_000_000n], ['0.0000001', 1n], ['12.5', 125_000_000n], ['0', 0n]] as const) {
    assert.equal(parseAmount(text, 7), units);
    assert.equal(formatAmount(units, 7), text);
  }
  assert.equal(formatAmount(12n, 0), '12');
  for (const text of ['', '-1', '1,5', '1e3', '.5', '1.', '0.00000001', ' 1']) {
    assert.throws(() => parseAmount(text, 7), /amount/);
  }
});

test('tokens and recipients are checked', () => {
  const xlm = Asset.native().contractId(Networks.TESTNET);
  assert.equal(tokenAddress('native', Networks.TESTNET), xlm);
  assert.equal(tokenAddress(xlm, Networks.TESTNET), xlm);
  assert.equal(
    tokenAddress(`USDC:${RECIPIENT}`, Networks.TESTNET),
    new Asset('USDC', RECIPIENT).contractId(Networks.TESTNET),
  );
  assert.throws(() => tokenAddress('USDC', Networks.TESTNET), /token/);
  assert.equal(recipientAddress(RECIPIENT), RECIPIENT);
  assert.throws(() => recipientAddress(Keypair.random().secret()), /not an address/);
});

test('issuer keys come from the team, and only usable ones', async () => {
  const issuer = vercelIssuer('my-team');
  assert.equal(issuer, 'https://oidc.vercel.com/my-team');
  assert.throws(() => vercelIssuer('evil.com/x'), /slug/);

  let asked = '';
  const keys = await fetchSigningKeys(issuer, async (url, init) => {
    asked = String(url);
    assert.equal(init?.redirect, 'error');
    return Response.json({ keys: [KEY] });
  });
  assert.equal(asked, `${issuer}/.well-known/jwks`);
  assert.equal(keys[0]?.modulus.length, 256);

  await assert.rejects(fetchSigningKeys(issuer, async () => new Response('', { status: 404 })), /could not be downloaded/);
  for (const change of [{ e: 'Aw' }, { kty: 'EC' }, { alg: 'RS512' }, { n: 'AQAB' }, { kid: 1 }]) {
    assert.throws(() => readKeySet({ keys: [{ ...KEY, ...change }] }), /no key that the contract can use/);
  }
  assert.throws(() => readKeySet({ keys: [] }), /no key that the contract can use/);
});

test('constructor arguments follow the contract', () => {
  const [owner, token, cap, recipients, verifier] = constructorArgs({
    owner: new Uint8Array(65).fill(4),
    token: Asset.native().contractId(Networks.TESTNET),
    dailyCap: 5n,
    recipients: [RECIPIENT],
    issuer: 'https://issuer.invalid',
    projectId: 'prj_test',
    keys: readKeySet({ keys: [KEY] }),
    keyDelay: 3600n,
  }).map((value) => scValToNative(value));
  assert.equal(owner.length, 65);
  assert.equal(token, Asset.native().contractId(Networks.TESTNET));
  assert.equal(cap, 5n);
  assert.deepEqual(recipients, [RECIPIENT]);
  // The host refuses a struct whose names are not sorted.
  assert.deepEqual(Object.keys(verifier), ['issuer', 'key_delay', 'keys', 'project_id']);
  assert.deepEqual(Object.keys(verifier.keys[0]), ['kid', 'modulus']);
});

test('the test owner announces itself and signs like a passkey', async (t) => {
  const warn = mock.method(console, 'warn', () => {});
  t.after(() => warn.mock.restore());
  const owner = new TestOwner();
  const hash = createHash('sha256').update('call').digest();
  for (let round = 0; round < 8; round += 1) {
    const assertion = await owner.approve(hash, { title: 'Pause', details: [] });
    assert.ok(isApprovedBy(owner.publicKey, assertion));
    const s = BigInt(`0x${Buffer.from(assertion.signature.subarray(32)).toString('hex')}`);
    assert.ok(s <= 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n, 'low s');
    const [kind, proof] = scValToNative(ownerProof(assertion));
    assert.equal(kind, 'Owner');
    assert.deepEqual(Object.keys(proof), ['authenticator_data', 'client_data', 'signature']);
  }
  assert.equal(warn.mock.callCount(), 9);
  assert.ok(warn.mock.calls.every(({ arguments: [line] }) => String(line).startsWith('TEST OWNER')));
  assert.deepEqual(new TestOwner(owner.exportKey()).publicKey, owner.publicKey);
  assert.throws(() => new TestOwner('AAAA'), /EMPTYENV_TEST_OWNER_KEY/);
});

test('malformed signatures are refused', () => {
  for (const bytes of [[], [0x30, 0], [0x30, 2, 0x02, 0], [0x31, 6, 2, 1, 1, 2, 1, 1], [0x30, 6, 2, 9, 1, 2, 1, 1]]) {
    assert.throws(() => signatureFromDer(Uint8Array.from(bytes)), /unknown format/);
  }
  assert.equal(signatureFromDer(Uint8Array.from([0x30, 6, 2, 1, 1, 2, 1, 2])).length, 64);
});

test('generated keys stay in a private folder that git ignores', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-'));
  const error = mock.method(console, 'error', () => {});
  t.after(() => {
    error.mock.restore();
    delete process.env.EMPTYENV_TEST_OWNER_KEY;
    rmSync(folder, { recursive: true });
  });
  const store = new Store(join(folder, 'keys'));
  store.addSecret('EMPTYENV_TEST_OWNER_KEY', 'a+b/c==');
  assert.equal(statSync(store.secretsFile).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(folder, 'keys/.gitignore'), 'utf8'), '*\n');
  assert.ok(!JSON.stringify(error.mock.calls.map((call) => call.arguments)).includes('a+b/c'), 'never printed');
  process.env.EMPTYENV_TEST_OWNER_KEY = '';
  store.load();
  assert.equal(process.env.EMPTYENV_TEST_OWNER_KEY, 'a+b/c==');
  store.saveAccount('CABC', { owner: 'test' });
  assert.deepEqual(store.account('CABC'), { owner: 'test' });
  assert.equal(store.account('CDEF'), undefined);
});

test('a key is never added to a file that others can read', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-'));
  const error = mock.method(console, 'error', () => {});
  t.after(() => {
    error.mock.restore();
    delete process.env.EMPTYENV_TEST_OWNER_KEY;
    rmSync(folder, { recursive: true });
  });
  const store = new Store(folder);
  writeFileSync(store.secretsFile, '# copied from another computer\n', { mode: 0o644 });
  store.addSecret('EMPTYENV_TEST_OWNER_KEY', 'a+b/c==');
  assert.equal(statSync(store.secretsFile).mode & 0o777, 0o600);
});

test('mistakes are explained before anything is created', async (t) => {
  // Without it, a mistake that is no longer seen would reach testnet and Vercel.
  const bench = startBench();
  t.after(() => stopBench(bench));
  const download = mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }));
  const create = ['create', '--project', 'prj_test', '--cap', '5', '--recipient', RECIPIENT];
  const mistakes: [string[], RegExp][] = [
    [['create'], /--project/],
    [create, /who signs the tokens/],
    [[...create, '--team', 'a', '--test-issuer'], /who signs the tokens/],
    [[...create, '--team', 'a', '--environment', 'preview'], /production/],
    [[...create, '--team', 'a', '--owner', 'me'], /passkey or test/],
    ...['0', '1.5', '721', 'day'].map((delay): [string[], RegExp] => [[...create, '--team', 'a', '--key-delay', delay], /key-delay/]),
    [['create', '--project', 'p', '--cap', '5', '--team', 'a'], /recipient/],
    [['explode'], /Unknown command/],
    [['pause', '--account', RECIPIENT], /--account/],
    [['pause', '--secret', 'x'], /--secret/],
    [['pause', 'now'], /Unexpected/],
  ];
  for (const [args, message] of mistakes) await assert.rejects(run(args, bench.store), message);
  assert.equal(download.mock.callCount(), 0);
  assert.equal(bench.network.sent, 0);
});
