/** The two transactions that the demo sends by itself, on a network with every kind of trouble. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Asset, Keypair, Networks, Operation, type rpc, SorobanDataBuilder, type Transaction } from '@stellar/stellar-sdk';
import { EmptyenvError, toHex } from 'emptyenv';
import type { Network, Pending } from '../src/network.ts';
import { Store } from '../src/store.ts';
import { fundAccount } from '../src/transfer.ts';
import { sendUnchecked, type Stage } from '../shared/ledger.ts';
import { NoAnswer, patiently } from '../shared/patiently.ts';
import { buyUsdc } from '../shared/usdc.ts';

const MINUTE = 60_000;
const RUNNING = 'still running after an hour';
const now = () => Math.floor(Date.now() / 1000);
const NOT_FOUND = { status: 'NOT_FOUND', oldestLedgerCloseTime: 0 };
const closed = (status: string) => ({ status, latestLedgerCloseTime: now(), oldestLedgerCloseTime: 0 });
const EXPIRED = { ...NOT_FOUND, latestLedgerCloseTime: now() + 3600 };
const FROZEN = { ...NOT_FOUND, latestLedgerCloseTime: now() };

/** Time spent waiting, in milliseconds: only pauses make it pass. */
let elapsed: number;
let sent: string[];
let said: string[];
let saved: Pending[];
/** What the server does with each transaction, then with each question about one. */
let onSend: () => string;
let onAsk: () => object;
let network: Network;

beforeEach(() => {
  elapsed = 0;
  sent = [];
  said = [];
  saved = [];
  onSend = () => 'PENDING';
  onAsk = () => closed('SUCCESS');
  mock.method(performance, 'now', () => elapsed);
  mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) => {
    elapsed += ms;
    return setImmediate(callback);
  });
  const server = {
    getLedgerEntries: async () => ({ entries: [{ val: { type: 'account', value: { seqNum: BigInt(sent.length) } } }] }),
    sendTransaction: async (transaction: { hash(): Uint8Array }) => {
      sent.push(toHex(transaction.hash()));
      return { status: onSend() };
    },
    getTransaction: async (hash: string) => {
      assert.equal(hash, sent.at(-1), 'only the latest transaction is asked about');
      // Not an error, which would be tried again: a success ends every wait.
      return elapsed > 60 * MINUTE ? (said.push(RUNNING), closed('SUCCESS')) : onAsk();
    },
  };
  network = { server: server as unknown as rpc.Server, networkPassphrase: Networks.TESTNET };
});
afterEach(() => mock.restoreAll());

const [feeKey, other] = [Keypair.random(), Keypair.random()];
const TOKEN = Asset.native().contractId(Networks.TESTNET);
const SENDERS = {
  buyUsdc: { start: () => buyUsdc(network, feeKey, other, 1n, undefined, (pending) => saved.push(pending)), made: () => true, failed: () => false },
  sendUnchecked: {
    start: () => {
      const stage: Stage = { network, feeKey, account: TOKEN, token: TOKEN };
      const operation = Operation.invokeContractFunction({ contract: TOKEN, function: 'transfer', args: [] });
      return sendUnchecked(stage, operation, new SorobanDataBuilder().build());
    },
    made: () => ({ result: 'accepted', hash: sent.at(-1) }),
    failed: () => ({ result: 'failed for another reason', hash: sent.at(-1) }),
  },
};
const once = (answer: () => string) => {
  onSend = () => {
    onSend = () => 'PENDING';
    return answer();
  };
};
const lost = () => {
  throw new Error('socket closed');
};

for (const [name, { start, made, failed }] of Object.entries(SENDERS)) {
  const run = () => patiently<unknown>('send', start(), (line) => said.push(line));

  test(`${name}: a transaction is sent once and gives its result`, async () => {
    assert.deepEqual(await run(), made());
    onAsk = () => closed('FAILED');
    assert.deepEqual(await run(), failed());
    assert.equal(sent.length, 2);
    assert.deepEqual(said, []);
  });

  test(`${name}: after a lost answer or a duplicate, it is followed and not sent again`, async () => {
    once(lost);
    assert.deepEqual(await run(), made());
    assert.equal(sent.length, 1);
    assert.match(said[0]!, /socket closed/);
    once(() => 'DUPLICATE');
    assert.deepEqual(await run(), made());
    assert.equal(sent.length, 2);
  });

  test(`${name}: another one is sent only once the first can have no effect`, async () => {
    for (const status of ['ERROR', 'TRY_AGAIN_LATER']) {
      once(() => status);
      assert.deepEqual(await run(), made());
      assert.match(said.shift()!, new RegExp(`did not take the transaction \\(${status}\\)`));
      said = [];
    }
    onAsk = () => (sent.length === 5 ? EXPIRED : closed('SUCCESS'));
    assert.deepEqual(await run(), made());
    assert.match(said[0]!, /not included in time/);
    assert.equal(sent.length, 6);
  });

  test(`${name}: a server that no longer follows the network is waited for four minutes`, async () => {
    onAsk = () => FROZEN;
    await assert.rejects(run(), (error: Error) => {
      assert.ok(error instanceof NoAnswer);
      assert.match(error.message, /no new ledger for 4 minutes.*is not known: it may have been made/);
      return true;
    });
    assert.ok(elapsed >= 4 * MINUTE && elapsed < 5 * MINUTE, `${elapsed / 1000} s`);
    assert.equal(sent.length, 1);
    assert.deepEqual(said, []);
  });

  test(`${name}: a computer that slept is not a server that is stuck`, async () => {
    onAsk = () => {
      // Asleep for ten minutes, while the network went on without the transaction.
      if (sent.length > 1) return closed('SUCCESS');
      elapsed += 10 * MINUTE;
      return EXPIRED;
    };
    assert.deepEqual(await run(), made());
    assert.match(said[0]!, /not included in time/);
    assert.equal(sent.length, 2);
  });
}

test('a stuck server is recognized through the SDK and through a saved transfer', async () => {
  const stuck = new EmptyenvError('uncertain', 'stuck', { retry: 'same', serverStuck: true });
  let attempts = 0;
  const attempt = (work: () => Promise<unknown>) => patiently('pay', () => ((attempts += 1), work()), (line) => said.push(line));
  await assert.rejects(attempt(() => Promise.reject(stuck)), NoAnswer);
  assert.equal(attempts, 1);

  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-'));
  try {
    mock.method(console, 'error', () => {});
    const store = new Store(folder);
    store.savePending({ what: 'fund', link: 'https://example.invalid', hash: 'ab', deadline: now() + 60 });
    sent.push('ab');
    onAsk = () => FROZEN;
    await assert.rejects(attempt(() => fundAccount(network, store, feeKey, TOKEN, TOKEN, 1n)), NoAnswer);
    assert.equal(attempts, 2);
    assert.equal(sent.length, 1);
    assert.ok(store.pending(), 'still to be looked for');
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('a purchase gives at most 3,000 test XLM', async () => {
  const { server } = network;
  const send = server.sendTransaction.bind(server);
  let most: string | undefined;
  mock.method(server, 'sendTransaction', (transaction: Transaction) => {
    for (const operation of transaction.operations) if (operation.type === 'pathPaymentStrictReceive') most = operation.sendMax;
    return send(transaction);
  });
  await SENDERS.buyUsdc.start()();
  assert.equal(Number(most), 3_000);
});

test('a purchase is saved before it is sent', async () => {
  onSend = () => {
    assert.deepEqual(saved.map(({ hash }) => hash), sent);
    return 'PENDING';
  };
  await SENDERS.buyUsdc.start()();
  assert.equal(saved.length, 1);
  assert.ok(Math.abs(saved[0]!.deadline - now() - 60) <= 2);
});
