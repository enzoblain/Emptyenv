/** A network in memory and a payment to make on it, for the tests of a call. */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { inspect } from 'node:util';
import {
  Account,
  Address,
  Asset,
  Keypair,
  nativeToScVal,
  Networks,
  type rpc,
  SorobanDataBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { EmptyenvError, vercelSigner } from '../src/index.ts';

export const ACCOUNT = 'CA7JTFXBKSO5KYMWRLBDYLNDKLGGJAHXYBVAUFNC5BJSIVBWCHZFY24K';
export const TOKEN = Asset.native().contractId(Networks.TESTNET);
const jwt = (secondsLeft: number) => {
  const claims = JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsLeft });
  return `c2VjcmV0.${Buffer.from(claims).toString('base64url')}.c2VjcmV0`;
};
export const JWT = jwt(2 * 60 * 60);

/** An amount, as the token contract takes it. */
export const unit = (value: bigint) => nativeToScVal(value, { type: 'i128' });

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

/** What the network reports when the account refuses with `code`. */
export function refusedWith(code: number): xdr.DiagnosticEvent[] {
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

/** The network of the test that runs. */
export let network: FakeNetwork;
export const connection = () => ({
  feeKey: Keypair.random(),
  server: network as unknown as rpc.Server,
  networkPassphrase: Networks.TESTNET,
});
export const payment = () => ({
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

/** The error of a promise that must fail, checked not to show the token. */
export async function failure(promise: Promise<unknown>): Promise<EmptyenvError> {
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

/** Gives each test its own network: call it from `beforeEach`. */
export function startNetwork(): void {
  network = new FakeNetwork();
  mock.restoreAll();
  // Waiting is not what these tests are about.
  mock.method(globalThis, 'setTimeout', (callback: () => void) => setImmediate(callback));
}
