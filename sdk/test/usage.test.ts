import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Address, Keypair, type xdr } from '@stellar/stellar-sdk';
import { preparePayment, vercelSigner } from '../src/index.ts';
import { ACCOUNT, failure, JWT, network, payment, startNetwork } from './fake-network.ts';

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

// The ledger and the token each have a limit after which an absent record proves
// nothing: on the wrong side of it, "safe to pay again" could pay twice.
test('the nonce alone proves an unused payment for 700 ledgers, not one more', async () => {
  const key = Keypair.random();
  network.payer = key.publicKey();
  const createdAt = network.ledger;
  const call = await preparePayment({ ...payment(), from: key });
  network.ledger = createdAt + 700;
  assert.equal(await call.settle(), undefined);
  network.ledger += 1;
  assert.equal((await failure(call.settle())).retry, 'check');
});

test('a token proves an unused payment until 60 seconds before it expires', async (t) => {
  const call = await preparePayment(payment());
  // Past what the nonce alone proves, so that only the token's time limit decides.
  network.ledger += 701;
  const { exp } = JSON.parse(Buffer.from(JWT.split('.')[1]!, 'base64url').toString()) as { exp: number };
  let secondsLeft = 61;
  t.mock.method(Date, 'now', () => (exp - secondsLeft) * 1000);
  assert.equal(await call.settle(), undefined);
  for (secondsLeft of [60, 59]) {
    assert.equal((await failure(call.settle())).retry, 'check', `${secondsLeft} s before expiry`);
  }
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

test('settle gives up after five failures in a row, not five in all', async () => {
  const call = await preparePayment(payment());
  const read = network.getLedgerEntries.bind(network);
  const answers = async (list: string) => {
    const left = [...list];
    network.getLedgerEntries = async (...keys) => {
      if (left.shift() === 'x') throw new Error('socket closed');
      network.ledger = call.validUntilLedger + (left.length === 0 ? 1 : 0);
      return read(...keys);
    };
    return call.settle();
  };
  assert.equal(await answers('xxxx.xxxx.'), undefined);
  assert.equal((await failure(answers('xxxxx.'))).kind, 'uncertain');
});

// A record looked for under another name is never found, and a payment that was
// made then looks unused.
test('looks for the nonce and for the call hash that the token was issued for', async () => {
  const asked: string[] = [];
  const from = vercelSigner({
    account: ACCOUNT,
    tokenSource: { getToken: async (audience) => (asked.push(audience), JWT) },
  });
  const call = await preparePayment({ ...payment(), from });
  const read = network.getLedgerEntries.bind(network);
  let keys: xdr.LedgerKey[] = [];
  network.getLedgerEntries = async (...wanted) => read(...(keys = wanted));
  network.ledger = call.validUntilLedger + 1;
  assert.equal(await call.settle(), undefined);

  const [nonce, used] = keys.map((key) => {
    assert.ok(key.type === 'contractData');
    assert.equal(Address.fromScAddress(key.value.contract).toString(), ACCOUNT);
    assert.equal(key.value.durability.name, 'temporary');
    return key.value.key;
  });
  assert.ok(nonce?.type === 'scvLedgerKeyNonce');
  assert.equal(nonce.value.nonce, network.nonce);
  assert.ok(used?.type === 'scvVec');
  const [name, hash] = used.vec ?? [];
  assert.ok(name?.type === 'scvSymbol' && hash?.type === 'scvBytes');
  assert.equal(name.value, 'Used');
  assert.deepEqual([Buffer.from(hash.bytes.toBytes()).toString('hex')], asked);
});
