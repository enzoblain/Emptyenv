import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { inspect } from 'node:util';
import { pay, preparePayment } from '../src/index.ts';
import { failure, JWT, network, payment, refusedWith, startNetwork } from './fake-network.ts';

beforeEach(startNetwork);

test('pays, simulating again with the signed entry', async () => {
  const { hash } = await pay(payment());
  assert.match(hash ?? '', /^[0-9a-f]{64}$/);
  assert.deepEqual(network.simulatedEntries, [0, 1]);
});

test('retries with the same authorization', async () => {
  network.onSend = [
    () => ({ status: 'ERROR' }),
    () => ({ status: 'TRY_AGAIN_LATER' }),
    () => {
      throw new Error(`connection lost while sending ${JWT}`);
    },
  ];
  network.getTransaction = async (hash) =>
    network.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime: Infinity };
  await pay(payment());
  assert.equal(network.sent.length, 4);
  assert.equal(new Set(network.sent).size, 1);
  assert.equal(network.tokensIssued, 1);
});

test('does not send again when the lost request had arrived', async () => {
  network.onSend = [
    (hash) => {
      network.land(hash);
      throw new Error('connection lost');
    },
  ];
  assert.ok((await pay(payment())).hash);
  assert.equal(network.sent.length, 1);
});

test('submitting a paid call again pays nothing more', async () => {
  const call = await preparePayment(payment());
  const first = await call.submit();
  assert.deepEqual(await call.submit(), first);
  assert.equal(network.sent.length, 1);
});

test('reports why the account refused, before sending', async () => {
  network.refusal = refusedWith(6);
  const error = await failure(pay(payment()));
  assert.equal(error.kind, 'refused');
  assert.deepEqual(error.refusal, { code: 6, name: 'UnknownRecipient' });
  assert.match(error.message, /allow list/);
  assert.equal(error.retry, 'same');
  assert.equal(network.sent.length, 0);

  network.refusal = undefined;
  await error.call!.submit();
  assert.equal(network.tokensIssued, 1);
});

test('a fee key without an account sends nothing, and the same call pays once it has one', async () => {
  const { feeAccount } = network;
  const call = await preparePayment(payment());
  network.feeAccount = undefined;
  const error = await failure(call.submit());
  assert.equal(error.kind, 'failed');
  assert.equal(error.retry, 'same');
  assert.match(error.message, /not sent: the fee key has no account/);
  assert.equal(network.sent.length, 0);

  network.feeAccount = feeAccount;
  assert.ok((await error.call!.submit()).hash);
  assert.equal(network.sent.length, 1);
  assert.equal(network.tokensIssued, 1);
});

test('reports a refusal on the ledger with its transaction', async () => {
  network.onSend = [
    (hash) => {
      network.outcomes.set(hash, { status: 'FAILED', diagnosticEventsXdr: refusedWith(1) });
    },
  ];
  const error = await failure(pay(payment()));
  assert.equal(error.refusal?.name, 'Paused');
  assert.match(error.hash ?? '', /^[0-9a-f]{64}$/);
  assert.equal(error.retry, 'same');
});

test('an unreachable network is uncertain, never a reason to pay anew', async () => {
  const call = await preparePayment(payment());
  network.getLedgerEntries = async () => {
    throw new Error(JWT);
  };
  const error = await failure(call.submit());
  assert.equal(error.kind, 'uncertain');
  assert.equal(error.retry, 'same');
});

test('five attempts, further and further apart, and not one more', async () => {
  const pauses: number[] = [];
  mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) => {
    pauses.push(ms);
    setImmediate(callback);
  });
  const call = await preparePayment(payment());
  network.outages = 5;
  assert.equal((await failure(call.submit())).kind, 'uncertain');
  assert.equal(network.outages, 0);
  assert.deepEqual(pauses, [1500, 3000, 4500, 6000]);

  network.outages = 4;
  assert.ok((await call.submit()).hash, 'the fifth attempt pays');
});

test('the last temporary problem is told after five attempts', async () => {
  const notIncluded = async () => ({ status: 'NOT_FOUND', latestLedgerCloseTime: Infinity });
  for (const [answer, told] of [
    [{ status: 'ERROR', errorResult: { result: { type: 'txBadSeq' } } }, 'the network rejected the transaction (txBadSeq)'],
    [{ status: 'ERROR' }, 'the network rejected the transaction (no reason given)'],
    [{ status: 'TRY_AGAIN_LATER' }, 'the network is busy'],
    [{ status: 'PENDING' }, 'the transaction was not included in time'],
  ] as const) {
    startNetwork();
    network.getTransaction = notIncluded;
    network.onSend = Array(5).fill(() => answer);
    const error = await failure(pay(payment()));
    assert.equal(error.kind, 'uncertain');
    assert.ok(error.message.includes(`after 5 attempts: ${told}.`), error.message);
    assert.equal(network.sent.length, 5);
  }
  startNetwork();
  const call = await preparePayment(payment());
  network.outages = Infinity;
  assert.match((await failure(call.submit())).message, /after 5 attempts: the RPC server could not be reached\./);
});

test('the call does not show its token when logged', async () => {
  const call = await preparePayment(payment());
  assert.ok(!inspect(call, { depth: 9, showHidden: true }).includes(JWT));
  assert.ok(!JSON.stringify(call).includes(Buffer.from(JWT).toString('base64').slice(4, 20)));
});

test('an earlier attempt that lands late is not reported as refused', async () => {
  let first = '';
  network.onSend = [
    (hash) => {
      first = hash;
      // The answer and the next question are lost; then it is included.
      network.outages = 1;
    },
  ];
  const simulate = network.simulateTransaction.bind(network);
  let signedSimulations = 0;
  network.simulateTransaction = async (tx) => {
    const [operation] = tx.operations;
    if (operation?.type === 'invokeHostFunction' && operation.auth?.length && (signedSimulations += 1) === 2) {
      network.land(first);
      network.refusal = refusedWith(7);
    }
    return simulate(tx);
  };
  assert.deepEqual(await pay(payment()), { hash: first });
  assert.equal(network.sent.length, 1);
});

test('a payment made by someone else with the same authorization is a success', async () => {
  network.onSend = [
    (hash) => {
      network.used = true;
      network.outcomes.set(hash, { status: 'FAILED', diagnosticEventsXdr: [] });
    },
  ];
  assert.deepEqual(await pay(payment()), { hash: undefined });
});
