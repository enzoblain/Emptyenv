import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTRACT_CODE } from '../../cli/src/deployment.ts';
import { NoAnswer } from '../../cli/shared/patiently.ts';
import { demo } from '../demo/scenario.ts';
import { FakeTestnet } from '../../cli/test/shared/fake-testnet.ts';

const WASM_FILE = new URL('../../contracts/emptyenv_account.wasm', import.meta.url);
const WASM = readFileSync(WASM_FILE);
const VARIABLES = ['FEE_PAYER_SECRET_KEY', 'STELLAR_RPC_URL'];

let testnet: FakeTestnet;
let printed: string[];
const play = () => demo((line) => printed.push(line));
const output = () => printed.join('\n');
/** The titles marked as wrong. */
const failures = () => printed.filter((line) => line.includes('[FAIL]')).map((line) => line.split('[FAIL]')[1]!.trim());

beforeEach(() => {
  testnet = new FakeTestnet();
  testnet.wasm = WASM;
  testnet.install();
  printed = [];
  for (const stream of ['log', 'warn', 'error'] as const) {
    mock.method(console, stream, (line: string) => printed.push(line));
  }
  // Every pause ends at once.
  mock.method(globalThis, 'setTimeout', (callback: () => void) => setImmediate(callback));
});

afterEach(() => {
  mock.restoreAll();
  for (const name of VARIABLES) delete process.env[name];
});

test('the contract artifact is the code the command deploys', () => {
  assert.equal(createHash('sha256').update(WASM).digest('hex'), CONTRACT_CODE);
});

test('every result is the expected one, and says where to check it', async () => {
  assert.equal(await play(), true, output());
  const text = output();
  assert.deepEqual(failures(), []);
  for (const reason of [
    '1 Paused', '6 UnknownRecipient', '7 OverCap', '8 Replayed', '10 MalformedToken', '14 BadSignature',
    '16 WrongAudience', '17 WrongProject', '18 WrongEnvironment', '19 Expired',
  ]) {
    assert.match(text, new RegExp(`actual    refused, ${reason}`));
  }
  assert.equal(text.match(/failed transaction https:/g)?.length, 3, 'no token, replay and preview are really sent');
  assert.equal(text.match(/^ +proof +\S/gm)?.length, text.match(/\[ok\]/g)?.length);
  assert.equal(testnet.sent, 8);
  assert.match(text, /24 of 24 results are the expected ones/, 'no case is left out');
});

test('a first payment that is refused ends the demo there', async () => {
  testnet.beforeAnswer = (method) => {
    // The last question before the payment.
    if (method === 'getContractWasmByContractId') testnet.account.cap = 0n;
  };
  assert.equal(await play(), false);
  assert.deepEqual(failures(), ['The server pays 1 XLM with vercelSigner']);
  assert.match(output(), /1 of 2 results are the expected ones/);
  assert.doesNotMatch(output(), /I am the thief/);
});

test('it says at both ends that the tokens are not from Vercel', async () => {
  await play();
  const notices = printed.flatMap((line, index) => (line.startsWith('TEST TOKENS') ? [index] : []));
  assert.equal(notices.length, 2);
  assert.equal(notices[0], 0);
  assert.equal(notices[1], printed.length - 3);
});

test('it never prints a token, a private key or the address of a private server', async () => {
  process.env.STELLAR_RPC_URL = 'https://rpc.example.invalid/private-access-key';
  process.env.FEE_PAYER_SECRET_KEY = 'the-own-key-of-the-person';
  await play();
  const text = output();
  assert.doesNotMatch(text, /eyJ/, 'a token, or its header or claims');
  assert.doesNotMatch(text, /MII|MIG/, 'a private key of the issuer or of the owner');
  assert.doesNotMatch(text, /private-access-key|the-own-key-of-the-person/);
});

for (const [code, title] of [
  [1, 'A correct payment while paused'],
  [6, 'Recipient that is not allowed'],
  [7, '6 XLM, over the daily cap of 5'],
  [17, 'Token of another project'],
  [19, 'Token that expired a minute ago'],
] as const) {
  test(`an account that forgets refusal ${code} fails the demo`, async () => {
    testnet.account.forgets.add(code);
    assert.equal(await play(), false);
    assert.deepEqual(failures(), [title]);
    assert.match(output(), new RegExp(`Not as expected:.* ${title.slice(0, 12)}`));
  });
}

test('an account that accepts preview tokens fails the demo, on the ledger too', async () => {
  testnet.account.forgets.add(18);
  assert.equal(await play(), false);
  assert.deepEqual(failures(), [
    "With a preview's token",
    // Its authorization was used up by the preview.
    'The very same call, with a production token',
  ]);
});

test('an account that accepts any well-formed owner approval fails the demo', async () => {
  testnet.account.acceptsAnyOwner = true;
  assert.equal(await play(), false);
  assert.deepEqual(failures(), ["The thief forges the owner's approval with his own P-256 key"]);
});

test('other code than the one of the repository fails the demo', async () => {
  testnet.wasm = new Uint8Array([1]);
  assert.equal(await play(), false);
  assert.deepEqual(failures(), ['The account runs the code built from soroban/']);
});

test('after a testnet reset, it installs the code from the repository', async () => {
  testnet.codeInstalled = false;
  testnet.wasm = new Uint8Array();
  assert.equal(await play(), true, output());
  assert.deepEqual(Buffer.from(testnet.uploaded!), WASM);
});

test('short outages are announced and repaired without paying twice', async () => {
  const seen = new Map<string, number>();
  testnet.beforeAnswer = (method) => {
    const count = (seen.get(method) ?? 0) + 1;
    seen.set(method, count);
    if (count % 7 === 1) throw new Error('socket closed');
  };
  assert.equal(await play(), true, output());
  assert.match(output(), /testnet problem while trying to .*\n.*trying again \(2 of 6\)/);
});

test('lost answers do not send anything twice', async () => {
  testnet.losesAnswers = true;
  assert.equal(await play(), true, output());
  assert.equal(testnet.sent, 8);
});

test('a payment made without a visible transaction is not made again', async () => {
  // After the payment, one poll fails and the next answers come from a server
  // that lags: it knows that the authorization was used, not by which transaction.
  let polls = 0;
  testnet.beforeAnswer = (method) => {
    if (method !== 'getTransaction' || testnet.sent !== 3) return;
    polls += 1;
    testnet.lags = polls <= 3;
    if (polls === 1) throw new Error('socket closed');
  };
  assert.equal(await play(), true, output());
  assert.match(output(), /its transaction is not visible yet/, 'the case was reached');
  assert.equal(testnet.sent, 8);
});

test('a silent testnet stops the demo with the step that failed', async () => {
  let asked = 0;
  testnet.beforeAnswer = () => {
    asked += 1;
    throw new Error('socket closed');
  };
  await assert.rejects(play(), (error) => error instanceof NoAnswer && /friendbot/.test(error.message));
  // Two fundings run together, and the first to fail ends the demo. The other
  // must end too, before the real network comes back behind it.
  for (let before = -1; before !== asked; ) {
    before = asked;
    for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  }
});

for (const [what, setup, status, message] of [
  ['a good account', '', 0, /Finished in/],
  ['an account that accepts preview tokens', 'testnet.account.forgets.add(18);', 1, /Not as expected/],
  ['a silent testnet', 'testnet.beforeAnswer = () => { throw new Error("closed"); };', 1, /remaining cases were not tried/],
] as const) {
  test(`the command exits with ${status} on ${what}`, () => {
    const fake = `
      import { readFileSync } from 'node:fs';
      import { FakeTestnet } from ${JSON.stringify(import.meta.resolve('../../cli/test/shared/fake-testnet.ts'))};
      const testnet = new FakeTestnet();
      testnet.wasm = readFileSync(new URL(${JSON.stringify(WASM_FILE.href)}));
      ${setup}
      testnet.install();
      globalThis.setTimeout = (callback) => setImmediate(callback);`;
    const main = fileURLToPath(import.meta.resolve('../demo/main.ts'));
    const { status: code, stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(fake)}`, main],
      { encoding: 'utf8' },
    );
    assert.equal(code, status, stdout + stderr);
    assert.match(stdout + stderr, message);
  });
}
