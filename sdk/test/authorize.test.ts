import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Address, Keypair, scValToNative, xdr } from '@stellar/stellar-sdk';
import { accountSigner, pay, type Payer, preparePayment } from '../src/index.ts';
import { ACCOUNT, failure, network, payment, startNetwork, TOKEN, unit } from './fake-network.ts';

beforeEach(startNetwork);

test('the fee key cannot be the payer', async () => {
  const feeKey = Keypair.random();
  await assert.rejects(pay({ ...payment(), feeKey, from: feeKey }), /fee key/);
});

const elsewhere = Keypair.random().publicKey();
const tampering: [string, () => void][] = [
  ['recipient', () => (network.tamper = (c) => ({ ...c, args: [c.args[0]!, new Address(elsewhere).toScVal(), c.args[2]!] }))],
  ['amount', () => (network.tamper = (c) => ({ ...c, args: [c.args[0]!, c.args[1]!, unit(999n)] }))],
  ['function', () => (network.tamper = (c) => ({ ...c, functionName: 'approve' }))],
  ['contract', () => (network.tamper = (c) => ({ ...c, contract: ACCOUNT }))],
  [
    'hidden second call',
    () => {
      network.subInvocations = [
        new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(TOKEN).toScAddress(),
              functionName: 'transfer',
              args: [],
            }),
          ),
          subInvocations: [],
        }),
      ];
    },
  ],
];

for (const [what, tamper] of tampering) {
  for (const kind of ['vercelSigner', 'Keypair', 'owner'] as const) {
    test(`never signs another call chosen by the server: ${what}, ${kind}`, async () => {
      tamper();
      let signatures = 0;
      let from: Payer = payment().from;
      if (kind === 'Keypair') {
        const key = Keypair.random();
        network.payer = key.publicKey();
        const sign = key.sign.bind(key);
        key.sign = (data) => {
          signatures += 1;
          return sign(data);
        };
        from = key;
      } else if (kind === 'owner') {
        from = accountSigner(ACCOUNT, async () => {
          signatures += 1;
          return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Owner')]);
        });
      }
      const error = await failure(pay({ ...payment(), from }));
      assert.equal(error.kind, 'failed');
      assert.equal(error.retry, 'new');
      assert.match(error.message, /another call/);
      assert.equal(signatures + network.tokensIssued, 0);
      assert.equal(network.sent.length, 0);
    });
  }
}

test('the prover sees the call that its approval covers', async () => {
  const to = Keypair.random().publicKey();
  let shown: unknown[] = [];
  const from = accountSigner(ACCOUNT, async (_, call) => {
    shown = [call.contract, call.functionName, ...call.args.map((arg) => scValToNative(arg))];
    return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Owner')]);
  });
  await preparePayment({ ...payment(), from, to, amount: 5n });
  assert.deepEqual(shown, [TOKEN, 'transfer', ACCOUNT, to, 5n]);
});
