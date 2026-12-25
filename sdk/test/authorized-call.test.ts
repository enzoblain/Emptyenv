import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { inspect } from 'node:util';
import {
  Account,
  Address,
  Asset,
  Keypair,
  nativeToScVal,
  Networks,
  type rpc,
  scValToNative,
  SorobanDataBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { AuthorizedCall, pay, type Payer, preparePayment } from '../src/authorized-call.ts';
import { EmptyenvError } from '../src/errors.ts';
import { accountSigner, vercelSigner } from '../src/signer.ts';

const ACCOUNT = 'CA7JTFXBKSO5KYMWRLBDYLNDKLGGJAHXYBVAUFNC5BJSIVBWCHZFY24K';
const TOKEN = Asset.native().contractId(Networks.TESTNET);
const jwt = (secondsLeft: number) => {
  const claims = JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsLeft });
  return `c2VjcmV0.${Buffer.from(claims).toString('base64url')}.c2VjcmV0`;
};
const JWT = jwt(2 * 60 * 60);

type Invocation = { contract: string; functionName: string; args: xdr.ScVal[] };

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
  feeAccount: { val: object } | undefined = { val: { type: 'account', value: { seqNum: 1n } } };
  /** Changes what the simulation says must be authorized, as a hostile server would. */
  tamper: (call: Invocation) => Invocation = (call) => call;
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [];
  /** Requests that fail before the network answers again. */
  outages = 0;
  /** Last ledger that still holds the records of a used authorization. */
  remembersUntil = 1060;
  payer = ACCOUNT;

  private answer() {
    if (this.outages > 0) {
      this.outages -= 1;
      throw new Error(`socket closed ${JWT}`);
    }
  }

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
            address: new Address(this.payer).toScAddress(),
            nonce: this.nonce,
            signatureExpirationLedger: 0,
            signature: xdr.ScVal.scvVoid(),
          }),
        ),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            this.tampered(operation.func.value),
          ),
          subInvocations: this.subInvocations,
        }),
      }),
    ]);
  }

  private tampered(called: xdr.InvokeContractArgs): xdr.InvokeContractArgs {
    const { contract, functionName, args } = this.tamper({
      contract: Address.fromScAddress(called.contractAddress).toString(),
      functionName: called.functionName.toString(),
      args: called.args,
    });
    return new xdr.InvokeContractArgs({
      contractAddress: new Address(contract).toScAddress(),
      functionName,
      args,
    });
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

  async getTransaction(hash: string): Promise<unknown> {
    this.answer();
    return (
      this.outcomes.get(hash) ?? { status: 'NOT_FOUND', latestLedgerCloseTime: Date.now() / 1000 + 3600 }
    );
  }

  async getLedgerEntries(...keys: xdr.LedgerKey[]) {
    this.answer();
    const [key] = keys;
    if (key?.type === 'account') {
      return { entries: this.feeAccount ? [this.feeAccount] : [], latestLedger: this.ledger };
    }
    assert.equal(keys.length, this.payer === ACCOUNT ? 2 : 1, 'the nonce, and the used call hash of a token');
    const visible = this.used && this.ledger <= this.remembersUntil;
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

// Regressions found by the review of pull request 5.

const elsewhere = Keypair.random().publicKey();
const unit = (value: bigint) => nativeToScVal(value, { type: 'i128' });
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

test('a Keypair payment is unknown once its nonce may be forgotten', async () => {
  const key = Keypair.random();
  network.payer = key.publicKey();
  const call = await preparePayment({ ...payment(), from: key });
  network.ledger = call.validUntilLedger + 1;
  assert.equal(await call.settle(), undefined);
  network.ledger += 17_280;
  assert.equal((await failure(call.settle())).retry, 'check');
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

test('an outage is not reported as a missing fee account', async () => {
  network.outages = Infinity;
  network.getAccount = async () => {
    throw new Error('Account not found: G...');
  };
  assert.match((await failure(pay(payment()))).message, /could not be reached/);
  network.outages = 0;
  network.feeAccount = undefined;
  assert.match((await failure(pay(payment()))).message, /fee key has no account/);
});

test('a server that never answers is given up on', async () => {
  mock.restoreAll();
  const limit = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, 'timeout', () => limit(50));
  mock.method(globalThis, 'fetch', (_: unknown, init?: RequestInit) => {
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  const { server: _, ...options } = payment();
  const outcome = await Promise.race([
    failure(pay(options)),
    new Promise((resolve) => setTimeout(resolve, 3_000, 'still waiting')),
  ]);
  assert.ok(outcome instanceof EmptyenvError, String(outcome));
  assert.match(outcome.message, /could not be reached/);
});
