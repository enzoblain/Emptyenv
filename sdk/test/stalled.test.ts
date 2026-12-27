/** A server that answers, but whose latest ledger no longer changes. */
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { pay, preparePayment } from '../src/index.ts';
import { failure, network, payment, refusedWith, startNetwork } from './fake-network.ts';

const MINUTE = 60_000;
const LONG = 60 * MINUTE;
const RUNNING = 'still running after an hour';

/** Time that passed in the test, in milliseconds. */
let elapsed: number;
let closeTime: number;
let hourPassed: Promise<string>;

beforeEach(() => {
  startNetwork();
  elapsed = 0;
  closeTime = Math.floor(Date.now() / 1000);
  mock.method(performance, 'now', () => elapsed);
  const { promise, resolve } = Promise.withResolvers<string>();
  hourPassed = promise;
  // Only waiting makes time pass, and nothing waits for more than an hour.
  mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) => {
    elapsed += ms;
    if (elapsed > LONG) resolve(RUNNING);
    else setImmediate(callback);
  });
  network.getTransaction = async (hash) => network.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime: closeTime };
});

/** The error of a call that must end by itself, and never allow a new payment. */
async function ends(work: Promise<unknown>) {
  const error = await failure(Promise.race([work, hourPassed.then((text) => assert.fail(text))]));
  assert.equal(error.kind, 'uncertain');
  assert.equal(error.retry, 'same');
  assert.equal(error.serverStuck, true);
  assert.match(error.message, /no new ledger for 4 minutes/);
  assert.ok(elapsed >= 4 * MINUTE, 'long after the transaction expired');
  return error;
}

/** Sent, and accepted by the server, but not included. */
const pending = () => {};

test('pay ends as uncertain, and the same call then finds the payment', async () => {
  let sent = '';
  network.onSend = [(hash) => void (sent = hash)];
  const { call } = await ends(pay(payment()));
  network.land(sent);
  assert.deepEqual(await call!.submit(), { hash: sent });
  assert.equal(network.sent.length, 1);
  assert.equal(network.tokensIssued, 1);
});

test('failed requests do not restart the wait for a new ledger', async () => {
  network.onSend = [pending, pending, pending];
  const read = network.getTransaction;
  const failures = [100_000, 200_000];
  network.getTransaction = async (hash) => {
    if (elapsed < (failures[0] ?? Infinity)) return read(hash);
    failures.shift();
    throw new Error('socket closed');
  };
  await ends(pay(payment()));
  assert.deepEqual(failures, []);
  assert.equal(network.sent.length, 3);
  assert.ok(elapsed < 5 * MINUTE, `within the time of a function, not ${elapsed / 1000} s`);
});

test('settle ends as uncertain, and works again with the network', async () => {
  const call = await preparePayment(payment());
  assert.equal((await ends(call.settle())).call, call);
  network.ledger = call.validUntilLedger + 1;
  assert.equal(await call.settle(), undefined);
});

test('a refusal does not hide that an earlier attempt is still unknown', async () => {
  network.onSend = [pending];
  const { call } = await ends(pay(payment()));
  network.refusal = refusedWith(1);
  elapsed = 0;
  await ends(call!.submit());
});

test('a slow network that still advances is waited for', async () => {
  const call = await preparePayment(payment());
  const { validUntilLedger } = call;
  const read = network.getLedgerEntries.bind(network);
  network.getLedgerEntries = (...keys) => {
    // One ledger every three minutes, for more than half an hour.
    network.ledger = validUntilLedger - 10 + Math.floor(elapsed / (3 * MINUTE));
    return read(...keys);
  };
  assert.equal(await Promise.race([call.settle(), hourPassed]), undefined);
  assert.ok(elapsed > 30 * MINUTE);
});

test('a transaction is waited for as long as the network advances', async () => {
  let sent = '';
  network.onSend = [(hash) => void (sent = hash)];
  network.getTransaction = async (hash) => {
    if (elapsed > 10 * MINUTE && !network.used) network.land(sent);
    // A ledger every minute, whose clock is far behind ours.
    const latestLedgerCloseTime = closeTime - 3600 + Math.floor(elapsed / MINUTE);
    return network.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime };
  };
  assert.deepEqual(await Promise.race([pay(payment()), hourPassed]), { hash: sent });
});

// The server then answers from a ledger that stays behind: asking it again
// about these would hide the refusal for four minutes, then call it uncertain.
for (const [outcome, end] of Object.entries({
  'the network did not take': () => ({ status: 'ERROR' }),
  'the network was too busy for': () => ({ status: 'TRY_AGAIN_LATER' }),
  'failed on the ledger': (hash: string) =>
    void network.outcomes.set(hash, { status: 'FAILED', diagnosticEventsXdr: refusedWith(1) }),
  'expired': () => void (closeTime += 3600),
})) {
  test(`a transaction that ${outcome} is not asked about again`, async () => {
    network.onSend = [end];
    const read = network.getTransaction;
    network.getTransaction = async (hash) => {
      const answer = await read(hash);
      network.outcomes.clear();
      closeTime = Math.floor(Date.now() / 1000);
      return answer;
    };
    const simulate = network.simulateTransaction.bind(network);
    network.simulateTransaction = async (tx) => {
      if (network.sent.length > 0) network.refusal = refusedWith(1);
      return simulate(tx);
    };
    const error = await failure(pay(payment()));
    assert.equal(error.refusal?.name, 'Paused');
    assert.ok(elapsed < MINUTE, `${elapsed / 1000} s`);
    assert.equal(network.sent.length, 1);
  });
}
