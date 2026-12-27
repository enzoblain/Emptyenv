/** The commands on an account that exists: what is sent, and what is shown. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk';
import type { Request } from '../src/owner.ts';
import type { PasskeyPage } from '../src/passkey.ts';
import { TestOwner } from '../src/test-keys.ts';
import { type Bench, run, startBench, stopBench } from './bench.ts';
import { ACCOUNT, type Call, type FakeTestnet, TOKEN } from './fake-testnet.ts';

const [ALICE, BOB] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const VERCEL = 'https://oidc.vercel.com/my-team';

let bench: Bench;
let network: FakeTestnet;
/** What the owner was asked to approve, in order. */
let approved: Request[];

beforeEach(() => {
  bench = startBench();
  network = bench.network;
  approved = [];
  const approve = TestOwner.prototype.approve;
  mock.method(TestOwner.prototype, 'approve', function (this: TestOwner, hash: Uint8Array, request: Request) {
    approved.push(request);
    return approve.call(this, hash, request);
  });
});
afterEach(() => stopBench(bench));

const command = (...args: string[]) => run([...args, '--account', ACCOUNT, '--owner', 'test'], bench.store);
const output = () => bench.printed.join('\n');
const onAccount = (functionName: string, ...args: unknown[]): Call => ({ contract: ACCOUNT, functionName, args });

const ACTIONS: { args: string[]; calls: Call[]; titles: string[]; shown: [string, string] }[] = [
  {
    args: ['pause'],
    calls: [onAccount('set_paused', true)],
    titles: ['Pause server payments'],
    shown: ['Effect', 'The server cannot pay until you resume'],
  },
  {
    args: ['resume'],
    calls: [onAccount('set_paused', false)],
    titles: ['Resume server payments'],
    shown: ['Effect', 'The server can pay, within the rules'],
  },
  {
    args: ['set-cap', '--cap', '12.5'],
    calls: [onAccount('set_daily_cap', 12_500_000n)],
    titles: ['Change the daily cap'],
    shown: ['New cap per UTC day', '12.5 (12500000 units)'],
  },
  {
    args: ['allow', '--recipient', ALICE, '--recipient', BOB],
    calls: [onAccount('set_recipient', ALICE, true), onAccount('set_recipient', BOB, true)],
    titles: ['Allow a recipient', 'Allow a recipient'],
    shown: ['Recipient', ALICE],
  },
  {
    args: ['disallow', '--recipient', BOB],
    calls: [onAccount('set_recipient', BOB, false)],
    titles: ['Remove a recipient'],
    shown: ['Recipient', BOB],
  },
  {
    args: ['remove-key', '--kid', 'old'],
    calls: [onAccount('remove_key', 'old')],
    titles: ['Stop trusting an issuer key'],
    shown: ['Key', 'old'],
  },
  {
    args: ['withdraw', '--to', ALICE, '--amount', '2'],
    calls: [{ contract: TOKEN, functionName: 'transfer', args: [ACCOUNT, ALICE, 2_000_000n] }],
    titles: ['Withdraw money'],
    shown: ['Amount', '2 (2000000 units)'],
  },
];

for (const { args, calls, titles, shown } of ACTIONS) {
  test(`${args[0]}: the owner approves and sends exactly what was asked`, async () => {
    network.useTestOwner();
    // Not the usual 7, which a command could have assumed.
    network.decimals = 6;
    assert.equal(await command(...args), ACCOUNT);
    assert.deepEqual(network.calls, calls);
    assert.equal(network.sent, calls.length, 'one transaction for each action');
    assert.deepEqual(approved.map(({ title }) => title), titles);
    assert.deepEqual(approved[0]?.details[0], shown);
    for (const hash of network.made.keys()) {
      assert.match(output(), new RegExp(`${calls[0]!.functionName}: https://stellar\\.expert/explorer/testnet/tx/${hash}`));
    }
  });
}

test('fund: the fee key sends the amount to the account, without the owner', async () => {
  network.decimals = 6;
  await command('fund', '--amount', '1.5');
  const feeKey = Keypair.fromSecret(process.env.FEE_PAYER_SECRET_KEY!).publicKey();
  assert.deepEqual(network.calls, [{ contract: TOKEN, functionName: 'transfer', args: [feeKey, ACCOUNT, 1_500_000n] }]);
  assert.equal(approved.length, 0);
});

test('nothing is approved or sent for another owner, or for a mistake', async () => {
  network.useTestOwner();
  const refused = async (args: string[], message: RegExp) => {
    await assert.rejects(command(...args), message);
    assert.equal(approved.length, 0, args.join(' '));
    assert.equal(network.sent, 0, args.join(' '));
  };
  await refused(['withdraw', '--to', ALICE, '--amount', '0'], /greater than zero/);
  await refused(['withdraw', '--to', 'nobody', '--amount', '1'], /not an address/);
  await refused(['withdraw', '--amount', '1'], /--to/);
  await refused(['allow'], /--recipient/);
  await refused(['allow', '--recipient', ALICE, '--recipient', 'nobody'], /not an address/);
  await refused(['set-cap'], /--cap/);
  await refused(['remove-key'], /--kid/);

  network.owner = new Uint8Array(65).fill(4);
  for (const args of [['pause'], ['withdraw', '--to', ALICE, '--amount', '1']]) {
    await refused(args, /not this account's owner/);
  }
});

test('the owner is the one recorded at the creation, unless an option says otherwise', async () => {
  const owner = network.useTestOwner();
  const asked: (string | undefined)[] = [];
  const closed: string[] = [];
  const page = {
    approve: (hash: Uint8Array, request: Request, credentialId?: string) => {
      asked.push(credentialId);
      return owner.approve(hash, request);
    },
    close: async (outcome: string) => void closed.push(outcome),
  } as unknown as PasskeyPage;
  const pause = () => run(['pause', '--account', ACCOUNT], bench.store, page);

  await pause();
  assert.deepEqual(asked, [undefined], 'a passkey by default, any that the browser finds');
  bench.store.saveAccount(ACCOUNT, { owner: 'passkey', credentialId: 'abc' });
  await pause();
  assert.deepEqual(asked, [undefined, 'abc'], 'the passkey of this account');
  bench.store.saveAccount(ACCOUNT, { owner: 'test' });
  await pause();
  assert.equal(asked.length, 2, 'the software key, without the page');
  assert.equal(network.sent, 3);

  network.owner = new Uint8Array(65).fill(4);
  await assert.rejects(pause());
  assert.deepEqual(closed, ['Done', 'Done', 'Done', 'The command failed']);
});

test('no command works on another network than testnet', async () => {
  process.env.STELLAR_NETWORK_PASSPHRASE = Networks.PUBLIC;
  await assert.rejects(command('fund', '--amount', '1'), /only be created on testnet/);
  assert.equal(network.sent, 0);
});

test('EMPTYENV_ACCOUNT_ID names the account, and --account wins', async () => {
  process.env.EMPTYENV_ACCOUNT_ID = ACCOUNT;
  assert.equal(await run(['status'], bench.store), ACCOUNT);
  process.env.EMPTYENV_ACCOUNT_ID = TOKEN;
  assert.equal(await command('status'), ACCOUNT);
});

/** Makes Vercel publish these keys, each with its own modulus. */
function publish(...kids: string[]) {
  const keys = kids.map((kid, index) => ({
    kid,
    kty: 'RSA',
    alg: 'RS256',
    e: 'AQAB',
    n: Buffer.alloc(256, 0x80 + index).toString('base64url'),
  }));
  return mock.method(globalThis, 'fetch', async () => Response.json({ keys }));
}

test('add-keys: only the key that the account does not know is added', async () => {
  network.useTestOwner();
  network.identity = [VERCEL, 'prj_test'];
  network.keys.set('known', new Uint8Array(256).fill(0x80));
  const download = publish('known', 'new');
  await command('add-keys');
  assert.equal(String((download.mock.calls[0]!.arguments as unknown[])[0]), `${VERCEL}/.well-known/jwks`);
  assert.equal(network.sent, 1);
  const [call] = network.calls;
  assert.equal(call?.functionName, 'add_key');
  const [{ kid, modulus }] = call.args as [{ kid: string; modulus: Uint8Array }];
  assert.equal(kid, 'new');
  assert.ok(Buffer.from(modulus).equals(Buffer.alloc(256, 0x81)));
  const fingerprint = createHash('sha256').update(Buffer.alloc(256, 0x81)).digest('hex');
  assert.deepEqual(approved[0]?.details.slice(0, 2), [['Key', 'new'], ['SHA-256 of its modulus', fingerprint]]);
  assert.deepEqual(approved.map(({ title }) => title), ['Trust a new issuer key']);
});

test('add-keys: nothing is sent when every key is known', async () => {
  network.useTestOwner();
  network.identity = [VERCEL, 'prj_test'];
  network.keys.set('known', new Uint8Array(256).fill(0x80));
  publish('known');
  await command('add-keys');
  assert.match(output(), /already knows every published key; a new one waits for its delay/);
  assert.equal(approved.length, 0);
  assert.equal(network.sent, 0);
});

test('add-keys: a test issuer is refused, and asked for nothing', async () => {
  network.useTestOwner();
  const download = publish('new');
  await assert.rejects(command('add-keys'), /test issuer/);
  assert.equal(download.mock.callCount(), 0);
  assert.equal(network.sent, 0);
});

/** What `status` prints after a label. */
const field = (label: string) => new RegExp(`^${label}: +(.*)$`, 'm').exec(output())?.[1];

test('status: rules and balance are shown in the units of the token', async () => {
  const token = new Asset('USDC', ALICE).contractId(Networks.TESTNET);
  Object.assign(network, { token, decimals: 6, dailyCap: 5_500_000n, spentToday: 1_250_000n, identity: [VERCEL, 'prj_mine'] });
  network.balances.set(ACCOUNT, 12_000_001n);
  await command('status');
  assert.deepEqual(
    ['Account', 'Balance', 'Token', 'Payments', 'Daily cap', 'Project', 'Issuer'].map(field),
    [ACCOUNT, '12.000001', token, 'allowed', '5.5, 1.25 paid today (UTC)', 'prj_mine', VERCEL],
  );
  assert.equal(network.sent, 0);
});

test('status: a paused account is shown as paused', async () => {
  network.paused = true;
  await command('status');
  assert.equal(field('Payments'), 'paused');
});

test('status: says whether the server can pay each address that is asked about', async () => {
  network.recipients.add(ALICE);
  await command('status');
  assert.doesNotMatch(output(), /^(Recipient|Issuer key):/m, 'only when asked');
  await command('status', '--recipient', ALICE, '--recipient', BOB);
  assert.deepEqual(
    [...output().matchAll(/^Recipient: +(.*)$/gm)].map(([, line]) => line),
    [`${ALICE}, allowed: yes`, `${BOB}, allowed: no`],
  );
  assert.equal(network.sent, 0);
});

test('status: a wrong address is refused before anything is shown', async () => {
  for (const wrong of ['alice', `${ALICE.slice(0, -1)}${ALICE.endsWith('A') ? 'B' : 'A'}`]) {
    await assert.rejects(command('status', '--recipient', ALICE, '--recipient', wrong), new RegExp(`"${wrong}" is not an address`));
  }
  assert.equal(output(), '');
});

test('status: says whether an issuer key is trusted, and from when', async () => {
  network.keys.set('known', new Uint8Array(256).fill(0x80));
  await command('status', '--kid', 'known');
  await command('status', '--kid', 'other');
  network.keysActiveAt = Date.UTC(2100, 0, 1) / 1000;
  await command('status', '--kid', 'known');
  assert.deepEqual(
    [...output().matchAll(/^Issuer key: +(.*)$/gm)].map(([, line]) => line),
    ['known, trusted: yes', 'other, trusted: no', 'known, trusted: not before 2100-01-01T00:00:00.000Z'],
  );
});
