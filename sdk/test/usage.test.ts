import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { preparePayment } from '../src/index.ts';
import { failure, network, payment, startNetwork } from './fake-network.ts';

beforeEach(startNetwork);

test('only an expired, unused authorization allows a new payment', async () => {
  const call = await preparePayment(payment());
  network.ledger = call.validUntilLedger;
  assert.equal(await Promise.race([call.settle(), new Promise((r) => setImmediate(r, 'waiting'))]), 'waiting');
  network.ledger += 1;
  assert.equal(await call.settle(), undefined);
  const error = await failure(call.submit());
  assert.equal(error.kind, 'expired');
  assert.equal(error.retry, 'new');
});

test('a payment made just before expiry is still recognized', async () => {
  const call = await preparePayment(payment());
  const { hash } = await call.submit();
  network.ledger = call.validUntilLedger + 1;
  assert.deepEqual(await call.settle(), { hash });
});

test('a Keypair payment is unknown once its nonce may be forgotten', async () => {
  const key = Keypair.random();
  network.payer = key.publicKey();
  const call = await preparePayment({ ...payment(), from: key });
  network.ledger = call.validUntilLedger + 1;
  assert.equal(await call.settle(), undefined);
  network.ledger += 17_280;
  assert.equal((await failure(call.settle())).retry, 'check');
});

test('one network error does not stop settle, and silence is an EmptyenvError', async () => {
  const call = await preparePayment(payment());
  network.ledger = call.validUntilLedger + 1;
  network.outages = 1;
  assert.equal(await call.settle(), undefined);

  network.outages = Infinity;
  const error = await failure(call.settle());
  assert.equal(error.kind, 'uncertain');
  assert.equal(error.retry, 'same');
  assert.equal(error.call, call);
});
