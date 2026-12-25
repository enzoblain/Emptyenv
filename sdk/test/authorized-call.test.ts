import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { inspect } from 'node:util';
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  type rpc,
  SorobanDataBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { AuthorizedCall, pay, preparePayment } from '../src/authorized-call.ts';
import { EmptyenvError } from '../src/errors.ts';
import { vercelSigner } from '../src/signer.ts';

const ACCOUNT = 'CA7JTFXBKSO5KYMWRLBDYLNDKLGGJAHXYBVAUFNC5BJSIVBWCHZFY24K';
const TOKEN = Asset.native().contractId(Networks.TESTNET);
const JWT = 'c2VjcmV0.c2VjcmV0.c2VjcmV0';

/** A network in memory: just enough of the RPC server to follow one call. */
class FakeNetwork {
  ledger = 1000;
  used = false;
  tokensIssued = 0;
  /** Signed entries, in the order they were sent. */
  sent: string[] = [];
  simulatedEntries: number[] = [];
  outcomes = new Map<string, unknown>();
  /** What happens to each transaction sent; `land` by default. */
  onSend: ((hash: string) => unknown)[] = [];
  refusal: xdr.DiagnosticEvent[] | undefined;
  nonce = 7n;

  async getAccount(address: string) {
    return new Account(address, '1');
  }

  async simulateTransaction(tx: Transaction) {
    const [operation] = tx.operations;
    assert.ok(operation?.type === 'invokeHostFunction');
    const entries = operation.auth ?? [];
    this.simulatedEntries.push(entries.length);
    const base = { id: '1', latestLedger: this.ledger, events: [], _parsed: true };
    if (entries.length > 0) {
      if (this.refusal) {
        return { ...base, error: `HostError: Error(Auth, InvalidAction) ${JWT}`, events: this.refusal };
      }
      return this.success(base, []);
    }
    assert.ok(operation.func.type === 'hostFunctionTypeInvokeContract');
    this.nonce += 1n;
    return this.success(base, [
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
          new xdr.SorobanAddressCredentials({
            address: new Address(ACCOUNT).toScAddress(),
            nonce: this.nonce,
            signatureExpirationLedger: 0,
            signature: xdr.ScVal.scvVoid(),
          }),
        ),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            operation.func.value,
          ),
          subInvocations: [],
        }),
      }),
    ]);
  }

  private success(base: object, auth: xdr.SorobanAuthorizationEntry[]) {
    return {
      ...base,
      transactionData: new SorobanDataBuilder(),
      minResourceFee: '100',
      result: { auth, retval: xdr.ScVal.scvVoid() },
    };
  }

  async sendTransaction(tx: Transaction) {
    const [operation] = tx.operations;
    assert.ok(operation?.type === 'invokeHostFunction');
    this.sent.push(operation.auth![0]!.toXdr('base64'));
    const hash = Buffer.from(tx.hash()).toString('hex');
    const outcome = this.onSend.shift() ?? (() => this.land(hash));
    return outcome(hash) ?? { status: 'PENDING', hash };
  }

  land(hash: string) {
    assert.ok(!this.used, 'the host refuses a nonce that was already used');
    this.used = true;
    this.outcomes.set(hash, { status: 'SUCCESS' });
  }

  async getTransaction(hash: string) {
    return (
      this.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime: Date.now() / 1000 + 3600 }
    );
  }

  async getLedgerEntries(...keys: xdr.LedgerKey[]) {
    assert.equal(keys.length, 2, 'the nonce and the used call hash');
    const visible = this.used && this.ledger <= 1060;
    return { entries: visible ? [{}] : [], latestLedger: this.ledger };
  }
}

function refusedWith(code: number): xdr.DiagnosticEvent[] {
  return [
    new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: xdr.ExtensionPoint.v0(),
        contractId: null,
        type: xdr.ContractEventType.diagnostic,
        body: xdr.ContractEventBody.v0(
          new xdr.ContractEventV0({
            topics: [xdr.ScVal.scvSymbol('error')],
            data: xdr.ScVal.scvVec([
              xdr.ScVal.scvString('failed account authentication with error'),
              new Address(ACCOUNT).toScVal(),
              xdr.ScVal.scvError(xdr.ScError.sceContract(code)),
            ]),
          }),
        ),
      }),
    }),
  ];
}

let network: FakeNetwork;
const connection = () => ({
  feeKey: Keypair.random(),
  server: network as unknown as rpc.Server,
  networkPassphrase: Networks.TESTNET,
});
const payment = () => ({
  ...connection(),
  from: vercelSigner({
    account: ACCOUNT,
    tokenSource: {
      async getToken() {
        network.tokensIssued += 1;
        return JWT;
      },
    },
  }),
  token: TOKEN,
  to: Keypair.random().publicKey(),
  amount: 1n,
});

async function failure(promise: Promise<unknown>): Promise<EmptyenvError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof EmptyenvError, String(error));
    assert.ok(!inspect(error, { depth: 9 }).includes(JWT), 'no token in a logged error');
    assert.ok(!JSON.stringify(error).includes(JWT));
    return error;
  }
  assert.fail('expected a failure');
}

beforeEach(() => {
  network = new FakeNetwork();
  mock.restoreAll();
  // Waiting is not what these tests are about.
  mock.method(globalThis, 'setTimeout', (callback: () => void) => setImmediate(callback));
});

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

test('a saved call can be resumed elsewhere without a second payment', async () => {
  const saved = (await preparePayment(payment())).save();
  await AuthorizedCall.restore(saved, connection()).submit();
  const receipt = await AuthorizedCall.restore(saved, connection()).submit();
  assert.deepEqual(receipt, { hash: undefined });
  assert.equal(network.sent.length, 1);
  assert.throws(() => AuthorizedCall.restore('AAAA', connection()), TypeError);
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

test('the call does not show its token when logged', async () => {
  const call = await preparePayment(payment());
  assert.ok(!inspect(call, { depth: 9, showHidden: true }).includes(JWT));
  assert.ok(!JSON.stringify(call).includes(Buffer.from(JWT).toString('base64').slice(4, 20)));
});

test('the fee key cannot be the payer', async () => {
  const feeKey = Keypair.random();
  await assert.rejects(pay({ ...payment(), feeKey, from: feeKey }), /fee key/);
});
