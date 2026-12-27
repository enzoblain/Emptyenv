/** A server that answers, but whose latest ledger no longer changes. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { follow, StuckServerError, testnet } from '../src/network.ts';
import { Store } from '../src/store.ts';
import { type Bench, run, startBench, stopBench } from './bench.ts';
import { ACCOUNT, type FakeTestnet, outage } from './fake-testnet.ts';

const MINUTE = 60_000;
const FUND = ['fund', '--account', ACCOUNT, '--amount', '10'];
const ALICE = Keypair.random().publicKey();
const CREATE = ['create', '--project', 'prj_new', '--cap', '5', '--recipient', ALICE, '--test-issuer', '--owner', 'test'];

/** Such a server answers "MissingValue" for an account that exists. */
const LINK_FIRST = /open the link\. Only if the transaction is missing there or failed, no account was made: run create again\.\nDo not decide from the status command/;

let bench: Bench;
let network: FakeTestnet;

beforeEach(() => {
  bench = startBench();
  network = bench.network;
  network.onSend = () => (network.frozen = true);
  // A wait without a bound then fails its test, instead of running for ever.
  network.beforeAnswer = () => {
    if (bench.elapsed > 60 * MINUTE) outage();
  };
});
afterEach(() => stopBench(bench));

/** Checks that a command gives up after four minutes, without a word that allows to pay again. */
async function givesUp(command: string[], waits = 1): Promise<string> {
  const start = bench.elapsed;
  const { message } = await run(command, new Store(bench.folder)).then(() => assert.fail('it ended'), (error: Error) => error);
  assert.match(message, /no new ledger for 4 minutes/);
  assert.match(message, /may have been made|may still be made/);
  assert.doesNotMatch(message, /[Tt]ry again|was not made|never will be|No account was created/);
  const waited = bench.elapsed - start;
  assert.ok(waited >= waits * 4 * MINUTE && waited < waits * 5 * MINUTE, `${waited / 1000} s`);
  return message;
}

/** The server follows the network again. */
function recovers(): void {
  network.frozen = false;
  network.onSend = () => {};
}

test('fund: gives up as unknown, and the next command finds the transfer', async () => {
  const message = await givesUp(FUND);
  const [hash] = [...network.made.keys()];
  assert.ok(message.includes(`/tx/${hash}`), 'where to look');
  assert.match(message, /looks for this transfer first, so running the command again does not repeat it/);

  await givesUp(FUND);
  assert.equal(network.sent, 1, 'nothing is sent while the result is unknown');
  recovers();
  await run(FUND, new Store(bench.folder));
  assert.equal(network.sent, 1, 'the money left once');
  assert.equal(bench.store.pending(), undefined);
});

test('withdraw: does not start while an earlier transfer is unknown', async () => {
  network.useTestOwner();
  await givesUp(FUND);
  await givesUp(['withdraw', '--account', ACCOUNT, '--to', ALICE, '--amount', '1', '--owner', 'test']);
  assert.equal(network.sent, 1);
  assert.match(bench.store.pending()!.what, /^fund /, 'the saved transfer is still the first one');
});

test('withdraw: gives up as unknown, and the next command finds the withdrawal', async () => {
  network.useTestOwner();
  const command = ['withdraw', '--account', ACCOUNT, '--to', ALICE, '--amount', '1', '--owner', 'test'];
  // The ledger that the server shows does not hold the approval either.
  const { used } = network;
  network.onSend = () => Object.assign(network, { frozen: true, used: new Set() });
  // Once for the transaction, once for the approval.
  await givesUp(command, 2);
  recovers();
  network.used = used;
  await run(command, new Store(bench.folder));
  assert.equal(network.sent, 1, 'the money left once');
});

test('create: keeps the account, and does not trust the server to say that there is none', async () => {
  const message = await givesUp(CREATE);
  const { account } = network;
  assert.ok(message.includes(`the account is ${account}. Do not send money to it yet`));
  assert.ok(message.includes(`/tx/${[...network.made.keys()][0]}`));
  assert.match(message, LINK_FIRST);
  assert.deepEqual(bench.store.account(account), { owner: 'test' });

  recovers();
  await run(['status', '--account', account, '--recipient', ALICE], new Store(bench.folder));
  await run(['resume', '--account', account], new Store(bench.folder));
  assert.equal(network.created.length, 1);
});

test('create: a server that is behind, then down, is not trusted either', async () => {
  network.beforeAnswer = () => {
    if (bench.elapsed > 2 * MINUTE) outage();
  };
  const { message } = await run(CREATE, bench.store).then(() => assert.fail('it ended'), (error: Error) => error);
  assert.doesNotMatch(message, /no new ledger/, 'another error than the one above');
  assert.match(message, LINK_FIRST);
  assert.deepEqual(bench.store.account(network.account), { owner: 'test' });
});

/** Follows a transaction that a server answers about as `answer` says. */
function followed(answer: () => object) {
  const { server } = testnet();
  server.getTransaction = (async () => answer()) as never;
  return follow(server, { hash: 'ab', deadline: 1_000_000 });
}

test('failed requests do not restart the wait for a new ledger', async () => {
  let polls = 0;
  await assert.rejects(
    followed(() => {
      if (bench.elapsed > 60 * MINUTE || (polls += 1) % 3 === 0) outage();
      return { status: 'NOT_FOUND', latestLedgerCloseTime: 999_000, oldestLedgerCloseTime: 0 };
    }),
    StuckServerError,
  );
  assert.ok(bench.elapsed < 5 * MINUTE, `${bench.elapsed / 1000} s`);
});

test('a slow network that still advances is waited for', async () => {
  // One ledger every three minutes, until the transaction is included.
  const result = await followed(() => ({
    status: bench.elapsed > 30 * MINUTE ? 'SUCCESS' : 'NOT_FOUND',
    latestLedgerCloseTime: 999_000 + Math.floor(bench.elapsed / (3 * MINUTE)),
    oldestLedgerCloseTime: 0,
  }));
  assert.equal(result?.status, 'SUCCESS');
});
