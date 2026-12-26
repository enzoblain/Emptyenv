import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { AuthorizedCall, preparePayment } from '../src/index.ts';
import { connection, failure, network, payment, startNetwork, unit } from './fake-network.ts';

/** Texts written by an earlier version of the SDK. */
const written = JSON.parse(readFileSync(new URL('saved-calls.json', import.meta.url), 'utf8')) as Record<
  'authorized' | 'sent' | 'keypair',
  string
>;

beforeEach(startNetwork);

test('a saved call can be resumed elsewhere without a second payment', async () => {
  const saved = (await preparePayment(payment())).save();
  await AuthorizedCall.restore(saved, connection()).submit();
  const receipt = await AuthorizedCall.restore(saved, connection()).submit();
  assert.deepEqual(receipt, { hash: undefined });
  assert.equal(network.sent.length, 1);
});

test('a saved call that no longer matches its request is not restored', async () => {
  const saved = JSON.parse((await preparePayment(payment())).save());
  saved.args[2] = unit(999n).toXdr('base64');
  for (const text of [JSON.stringify(saved), 'AAAA', '{}']) {
    const error = await failure(Promise.resolve().then(() => AuthorizedCall.restore(text, connection())));
    assert.equal(error.kind, 'uncertain');
    assert.equal(error.retry, 'check');
  }
  assert.equal(network.sent.length, 0);
});

for (const paid of [true, false]) {
  test(`a call restored too late is unknown, never "not made" (${paid ? 'paid' : 'unpaid'})`, async (t) => {
    const call = await preparePayment(payment());
    const saved = call.save();
    if (paid) await call.submit();
    // A day later, the ledger has dropped every record of it.
    network.ledger += 17_280;
    const day = Date.now() + 24 * 60 * 60 * 1000;
    t.mock.method(Date, 'now', () => day);
    for (const recover of ['submit', 'settle'] as const) {
      const error = await failure(AuthorizedCall.restore(saved, connection())[recover]());
      assert.equal(error.kind, 'uncertain', recover);
      assert.equal(error.retry, 'check');
      assert.match(error.message, /before paying again/);
      assert.ok(error.call);
    }
  });
}

test('a call saved again after sending finds its own transaction', async () => {
  const call = await preparePayment(payment());
  const { hash } = await call.submit();
  network.ledger += 17_280;
  assert.deepEqual(await AuthorizedCall.restore(call.save(), connection()).settle(), { hash });
});

test('a saved Keypair payment is settled while its nonce is kept', async () => {
  const key = Keypair.random();
  network.payer = key.publicKey();
  const call = await preparePayment({ ...payment(), from: key });
  const settle = () => AuthorizedCall.restore(call.save(), connection()).settle();
  network.ledger = call.validUntilLedger + 1;
  assert.equal(await settle(), undefined);
  network.ledger += 17_280;
  assert.equal((await failure(settle())).retry, 'check');
});

for (const state of ['authorized', 'sent', 'keypair'] as const) {
  test(`a call saved by an earlier version is read and saved again unchanged: ${state}`, () => {
    assert.equal(AuthorizedCall.restore(written[state], connection()).save(), written[state]);
  });
}

test('a payment authorized by an earlier version is sent as it was signed, once', async () => {
  const { entry } = JSON.parse(written.authorized) as { entry: string };
  assert.ok((await AuthorizedCall.restore(written.authorized, connection()).submit()).hash);
  assert.deepEqual(await AuthorizedCall.restore(written.authorized, connection()).submit(), { hash: undefined });
  assert.deepEqual(network.sent, [entry]);
});

test('a payment sent by an earlier version is found, not sent again', async () => {
  const { sent } = JSON.parse(written.sent) as { sent: [string, number][] };
  const hash = sent[0]![0];
  network.land(hash);
  assert.deepEqual(await AuthorizedCall.restore(written.sent, connection()).submit(), { hash });
  assert.equal(network.sent.length, 0);
});
