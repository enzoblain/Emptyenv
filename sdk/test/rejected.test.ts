/** A rejection is believed only once the ledger shows that the call was not made. */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Transaction, xdr } from '@stellar/stellar-sdk';
import { AuthorizedCall, pay, preparePayment } from '../src/index.ts';
import { connection, failure, network, payment, refusedWith, startNetwork } from './fake-network.ts';

beforeEach(startNetwork);

/** Makes the simulation of the signed call fail in the host, before the account runs. */
function hostRejects(reason: string, events: xdr.DiagnosticEvent[] = []) {
  const simulate = network.simulateTransaction.bind(network);
  network.simulateTransaction = async (tx: Transaction) => {
    const [operation] = tx.operations;
    if (operation?.type !== 'invokeHostFunction' || !operation.auth?.length) return simulate(tx);
    return { id: '1', latestLedger: network.ledger, events, _parsed: true, error: `HostError: ${reason}` };
  };
}

// The host refuses a used nonce, and the account a used call hash. Both mean
// that the payment went through, even if this server does not show it yet.
for (const [who, reject] of [
  ['the account', () => void (network.refusal = refusedWith(8))],
  ['the host', () => hostRejects('Error(Auth, ExistingValue)')],
] as const) {
  test(`"already used", said by ${who}, is never announced as a refusal`, async () => {
    reject();
    const error = await failure(pay(payment()));
    assert.equal(error.kind, 'uncertain');
    assert.equal(error.retry, 'same');
    assert.match(error.message, /after 5 attempts: the authorization was used/);
    assert.equal(network.sent.length, 0);

    network.used = true;
    assert.deepEqual(await error.call!.submit(), { hash: undefined }, 'once the server shows it');
  });
}

test('any other host error is a failure, told at once', async () => {
  for (const reason of ['Error(Auth, InvalidAction)', 'Error(Storage, ExistingValue)']) {
    startNetwork();
    hostRejects(reason);
    const error = await failure(pay(payment()));
    assert.equal(error.kind, 'failed');
    assert.ok(error.message.includes(reason));
    assert.deepEqual(network.simulatedEntries, [0], 'no other attempt');
  }
});

test('simulate tells a refusal from a network that does not answer', async () => {
  const call = await preparePayment(payment());
  await call.simulate();
  network.refusal = refusedWith(7);
  const refused = await failure(call.simulate());
  assert.equal(refused.kind, 'refused');
  assert.equal(refused.refusal?.name, 'OverCap');
  network.outages = 1;
  const silent = await failure(call.simulate());
  assert.equal(silent.kind, 'uncertain');
  assert.match(silent.message, /could not be reached/);
  assert.equal(network.sent.length, 0);
});

test('a transaction sent before a restart is still waited for when the call is refused', async () => {
  let first = '';
  network.onSend = [(hash) => void (first = hash)];
  network.getTransaction = async () => {
    throw new Error('socket closed');
  };
  const call = await preparePayment(payment());
  assert.equal((await failure(call.submit())).kind, 'uncertain');

  let questions = 0;
  network.getTransaction = async (hash) => {
    // Included only after the refusal and one more question.
    if (hash === first && network.refusal && (questions += 1) === 2) network.land(first);
    return network.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime: 0 };
  };
  const simulate = network.simulateTransaction.bind(network);
  network.simulateTransaction = async (tx) => {
    network.refusal = refusedWith(7);
    return simulate(tx);
  };
  assert.deepEqual(await AuthorizedCall.restore(call.save(), connection()).submit(), { hash: first });
  assert.equal(network.sent.length, 1);
});

test('a success seen once is the answer, even if the server then falls silent', async () => {
  // Once in the normal course, once after a refusal that came too early.
  for (const refusedFirst of [false, true]) {
    startNetwork();
    const answer = network.getTransaction.bind(network);
    network.getTransaction = async (hash) => {
      const result = (await answer(hash)) as { status: string };
      if (result.status === 'SUCCESS') network.outages = Infinity;
      return result;
    };
    let sent = '';
    if (refusedFirst) {
      network.onSend = [
        (hash) => {
          sent = hash;
          network.outages = 1;
        },
      ];
      const simulate = network.simulateTransaction.bind(network);
      network.simulateTransaction = async (tx) => {
        if (sent) {
          network.land(sent);
          network.refusal = refusedWith(7);
        }
        return simulate(tx);
      };
    }
    const { hash } = await pay(payment());
    assert.match(hash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(network.sent.length, 1);
  }
});

/** Sends a call whose fate stays unknown, then makes the account refuse the next simulation. */
async function sentThenRefused(then: (first: string) => void): Promise<AuthorizedCall> {
  let first = '';
  network.onSend = [
    (hash) => {
      first = hash;
      network.outages = Infinity;
    },
  ];
  const call = await preparePayment(payment());
  assert.equal((await failure(call.submit())).kind, 'uncertain');
  network.outages = 0;
  network.refusal = refusedWith(1);
  then(first);
  return call;
}

test('a lost question about an earlier attempt does not make the refusal true', async () => {
  let first = '';
  const call = await sentThenRefused((hash) => void (first = hash));
  const simulate = network.simulateTransaction.bind(network);
  const answer = network.getTransaction.bind(network);
  let refusals = 0;
  let lost = false;
  network.simulateTransaction = async (tx) => {
    refusals += 1;
    return simulate(tx);
  };
  network.getTransaction = async (hash) => {
    if (refusals === 1 && !lost) {
      lost = true;
      throw new Error('socket closed');
    }
    if (refusals > 1 && !network.used) network.land(first);
    return answer(hash);
  };
  assert.deepEqual(await call.submit(), { hash: first });
});

test('the reason of the refusal is the latest one, not that of an earlier attempt', async () => {
  const call = await sentThenRefused((first) =>
    network.outcomes.set(first, { status: 'FAILED', diagnosticEventsXdr: refusedWith(7) }),
  );
  const error = await failure(call.submit());
  assert.equal(error.refusal?.name, 'Paused');
  assert.equal(error.hash, undefined);
});

test('a refusal is told as soon as the earlier attempt can no longer be included', async () => {
  const call = await sentThenRefused(() => {});
  network.simulatedEntries = [];
  assert.equal((await failure(call.submit())).refusal?.name, 'Paused');
  assert.deepEqual(network.simulatedEntries, [1]);
});

test('an outage while a refusal is checked delays it, and nothing else', async () => {
  const call = await preparePayment(payment());
  network.refusal = refusedWith(6);
  const read = network.getLedgerEntries.bind(network);
  let refusals = 0;
  network.getLedgerEntries = async (...keys) => {
    if (network.simulatedEntries.length === 2 && (refusals += 1) === 1) throw new Error('socket closed');
    return read(...keys);
  };
  assert.equal((await failure(call.submit())).refusal?.name, 'UnknownRecipient');
  assert.deepEqual(network.simulatedEntries, [0, 1, 1]);
});

test('an expired authorization is told even if the server then falls silent', async () => {
  const call = await preparePayment(payment());
  network.ledger = call.validUntilLedger + 1;
  const read = network.getLedgerEntries.bind(network);
  network.getLedgerEntries = async (...keys) => {
    const answer = await read(...keys);
    network.outages = Infinity;
    return answer;
  };
  const error = await failure(call.submit());
  assert.equal(error.kind, 'expired');
  assert.equal(error.retry, 'new');
});

test('a lost answer is waited for before anything else is sent', async () => {
  let questions = 0;
  let first = '';
  network.onSend = [
    (hash) => {
      first = hash;
      throw new Error('connection lost');
    },
  ];
  network.getTransaction = async (hash) => {
    if (first && (questions += 1) === 3) network.land(first);
    return network.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime: 0 };
  };
  assert.deepEqual(await pay(payment()), { hash: first });
  assert.equal(network.sent.length, 1);
});
