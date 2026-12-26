import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { promisify } from 'node:util';
import {
  Account,
  Address,
  Asset,
  Keypair,
  nativeToScVal,
  Networks,
  rpc,
  SorobanDataBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { fetchSigningKeys } from '../src/issuer.ts';
import { run } from '../src/main.ts';
import { testnet } from '../src/network.ts';
import { TestOwner } from '../src/owner.ts';
import { describeCall, ownerActions } from '../src/owner-action.ts';
import { feeKey, Store } from '../src/store.ts';

const ACCOUNT = 'CA7JTFXBKSO5KYMWRLBDYLNDKLGGJAHXYBVAUFNC5BJSIVBWCHZFY24K';
const TOKEN = Asset.native().contractId(Networks.TESTNET);
const now = () => Math.floor(Date.now() / 1000);

/** Replaces the RPC server of the whole command. */
class FakeTestnet {
  ledger = 1000;
  accountExists = true;
  /** Successful transfers and calls, by transaction. */
  made = new Map<string, string>();
  sent = 0;
  /** What `getTransaction` does before it answers. */
  beforeAnswer: () => void = () => {};
  /** Fails this many reads of the authorization's records. */
  silentReads = 0;
  /** Each approval has its own nonce; the ledger keeps the used ones. */
  nonce = 7n;
  used = new Set<string>();
  /** What happens once a transaction arrived. */
  onSend: () => void = () => {};
  /** The server has dropped the period of earlier transactions. */
  forgets = false;
  /** Loses the transaction instead of including it. */
  drop = false;
  simulationError: string | undefined;
  owner = new Uint8Array(65).fill(4);
  /** Changes the call that the simulation asks to authorize. */
  tamper = (args: xdr.ScVal[]) => args;

  install() {
    const server = rpc.Server.prototype as unknown as Record<string, (...args: never[]) => unknown>;
    mock.method(server, 'getAccount', async (address: string) => {
      if (!this.accountExists) throw new Error(`Account not found: ${address}`);
      return new Account(address, '1');
    });
    mock.method(server, 'getLedgerEntries', async (key: xdr.LedgerKey) => {
      if (key.type !== 'account' && this.silentReads > 0) {
        this.silentReads -= 1;
        outage();
      }
      const found = key.type === 'account' && this.accountExists;
      const account = found ? [{ val: { type: 'account', value: { seqNum: 1n } } }] : [];
      return {
        entries: key.type === 'contractData' && this.used.has(key.value.key.toXdr('base64')) ? [{}] : account,
        latestLedger: this.ledger,
      };
    });
    mock.method(server, 'simulateTransaction', async (tx: Transaction) => this.simulate(tx));
    mock.method(server, 'sendTransaction', async (tx: Transaction) => {
      this.sent += 1;
      const hash = Buffer.from(tx.hash()).toString('hex');
      if (!this.drop) {
        this.made.set(hash, 'SUCCESS');
        const [operation] = tx.operations;
        const approval = operation?.type === 'invokeHostFunction' ? operation.auth?.[0]?.credentials : undefined;
        if (approval?.type === 'sorobanCredentialsAddressV2') {
          const { nonce } = approval.value;
          this.used.add(xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })).toXdr('base64'));
        }
      }
      this.onSend();
      return { status: 'PENDING', hash };
    });
    mock.method(server, 'getTransaction', async (hash: string) => {
      this.beforeAnswer();
      return {
        status: this.made.get(hash) ?? 'NOT_FOUND',
        latestLedgerCloseTime: now() + 3600,
        oldestLedgerCloseTime: this.forgets ? now() + 3600 : now() - 86_400,
      };
    });
  }

  private simulate(tx: Transaction) {
    const [operation] = tx.operations;
    assert.ok(operation?.type === 'invokeHostFunction');
    assert.ok(operation.func.type === 'hostFunctionTypeInvokeContract');
    const called = operation.func.value;
    const name = called.functionName.toString();
    const values: Record<string, xdr.ScVal> = {
      decimals: xdr.ScVal.scvU32(7),
      rules: nativeToScVal(
        { owner: this.owner, paused: false, token: new Address(TOKEN), daily_cap: 1n, spent_today: 0n },
        { type: { owner: ['symbol', null], paused: ['symbol', null], token: ['symbol', null], daily_cap: ['symbol', 'i128'], spent_today: ['symbol', 'i128'] } },
      ),
    };
    const base = { id: '1', latestLedger: this.ledger, events: [], _parsed: true };
    if (!values[name] && this.simulationError) return { ...base, error: this.simulationError };
    const byAccount = name !== 'transfer' || called.args[0]?.toXdr('base64') === new Address(ACCOUNT).toScVal().toXdr('base64');
    const auth =
      values[name] || operation.auth?.length || !byAccount
        ? []
        : [
            new xdr.SorobanAuthorizationEntry({
              credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
                new xdr.SorobanAddressCredentials({
                  address: new Address(ACCOUNT).toScAddress(),
                  nonce: (this.nonce += 1n),
                  signatureExpirationLedger: 0,
                  signature: xdr.ScVal.scvVoid(),
                }),
              ),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: called.contractAddress,
                    functionName: called.functionName,
                    args: this.tamper(called.args),
                  }),
                ),
                subInvocations: [],
              }),
            }),
          ];
    return {
      ...base,
      transactionData: new SorobanDataBuilder(),
      minResourceFee: '100',
      result: { auth, retval: values[name] ?? xdr.ScVal.scvVoid() },
    };
  }
}

let network: FakeTestnet;
let folder: string;
let store: Store;
let printed: string[];
const FUND = ['fund', '--account', ACCOUNT, '--amount', '10'];

beforeEach(() => {
  network = new FakeTestnet();
  network.install();
  folder = mkdtempSync(join(tmpdir(), 'emptyenv-'));
  store = new Store(folder);
  printed = [];
  for (const stream of ['log', 'error', 'warn'] as const) {
    mock.method(console, stream, (line: string) => printed.push(line));
  }
  mock.method(globalThis, 'setTimeout', (callback: () => void) => setImmediate(callback));
  process.env.FEE_PAYER_SECRET_KEY = Keypair.random().secret();
});

afterEach(() => {
  mock.restoreAll();
  for (const name of ['FEE_PAYER_SECRET_KEY', 'EMPTYENV_TEST_OWNER_KEY']) delete process.env[name];
  rmSync(folder, { recursive: true });
});

const outage = () => {
  throw new Error('socket closed');
};

test('fund: one failed poll does not lose the transfer', async () => {
  let polls = 0;
  network.beforeAnswer = () => {
    if ((polls += 1) === 1) outage();
  };
  await run(FUND, store);
  assert.equal(network.sent, 1);
  assert.match(printed.join('\n'), new RegExp([...network.made.keys()][0]!));
});

test('fund: running it again after an outage follows the first transfer', async () => {
  network.beforeAnswer = outage;
  const [hash] = await run(FUND, store).then(
    () => assert.fail('expected an unknown result'),
    (error: Error) => {
      assert.match(error.message, /does not repeat it/);
      return [[...network.made.keys()][0]!];
    },
  );
  network.beforeAnswer = () => {};
  await run(FUND, new Store(folder));
  assert.equal(network.sent, 1, 'the money left once');
  assert.match(printed.join('\n'), new RegExp(`tx/${hash}`));

  await run(FUND, store);
  assert.equal(network.sent, 2, 'asking once more is a new transfer');
});

test('fund: a transfer that never was included is sent again', async () => {
  network.beforeAnswer = outage;
  network.drop = true;
  await assert.rejects(run(FUND, store), /not known/);
  network.beforeAnswer = () => {};
  network.drop = false;
  await run(FUND, store);
  assert.equal(network.sent, 2);
  assert.equal(network.made.size, 1);
});

test('fund: a different transfer is still made after the first is found', async () => {
  network.beforeAnswer = outage;
  await assert.rejects(run(FUND, store));
  network.beforeAnswer = () => {};
  await run(['fund', '--account', ACCOUNT, '--amount', '3'], store);
  assert.equal(network.made.size, 2);
});

test("fund: token errors keep the token's meaning", async () => {
  for (const [code, meaning] of [[10, /balance is too low/], [13, /trustline/], [99, /#99/]] as const) {
    network.simulationError = `HostError: Error(Contract, #${code})`;
    await assert.rejects(run(FUND, store), (error: Error) => {
      assert.match(error.message, meaning);
      assert.doesNotMatch(error.message, /MalformedToken|KeyNotActive/);
      return true;
    });
  }
});

test('a fee key that friendbot did not fund is funded by the next command', async () => {
  delete process.env.FEE_PAYER_SECRET_KEY;
  network.accountExists = false;
  let available = false;
  const fundAddress = mock.method(rpc.Server.prototype, 'fundAddress', (async () => {
    if (!available) throw new Error('rate limited');
    network.accountExists = true;
  }) as never);
  await assert.rejects(feeKey(testnet(), store), /Friendbot did not fund G\w+\. Run the command again/);
  available = true;
  const key = await feeKey(testnet(), store);
  assert.equal(fundAddress.mock.callCount(), 2);
  assert.equal(key.secret(), process.env.FEE_PAYER_SECRET_KEY, 'the same key');
});

test('an owner action with a lost result is followed to its end', async () => {
  const owner = new TestOwner();
  process.env.EMPTYENV_TEST_OWNER_KEY = owner.exportKey();
  network.owner = Buffer.from(owner.publicKey) as never;
  let polls = 0;
  network.beforeAnswer = () => {
    // The network goes silent just after the withdrawal was sent.
    if ((polls += 1) > 1) return;
    network.silentReads = 4;
    outage();
  };
  const withdraw = ['withdraw', '--account', ACCOUNT, '--to', Keypair.random().publicKey(), '--amount', '1', '--owner', 'test'];
  await run(withdraw, store);
  assert.equal(network.sent, 1);
  assert.match(printed.join('\n'), /Waiting until this approval/);
});

/** Command line of a withdrawal by the software owner of the fake account. */
function withdrawal(): string[] {
  const owner = new TestOwner();
  process.env.EMPTYENV_TEST_OWNER_KEY = owner.exportKey();
  network.owner = Buffer.from(owner.publicKey) as never;
  return ['withdraw', '--account', ACCOUNT, '--to', Keypair.random().publicKey(), '--amount', '1', '--owner', 'test'];
}

test('withdraw: running it again after an outage does not withdraw twice', async () => {
  const command = withdrawal();
  network.onSend = () => {
    network.silentReads = Infinity;
    network.beforeAnswer = outage;
  };
  await assert.rejects(run(command, store));
  network.silentReads = 0;
  network.beforeAnswer = () => {};
  network.onSend = () => {};
  await run(command, new Store(folder));
  assert.equal(network.sent, 1, 'the money left once');
  assert.match(printed.join('\n'), new RegExp(`transfer: .*${[...network.made.keys()][0]}`));

  await run(command, store);
  assert.equal(network.sent, 2, 'asking once more is a new withdrawal');
});

test('withdraw: a command stopped just after sending does not withdraw twice', async () => {
  const command = withdrawal();
  const stopped = join(folder, 'stopped');
  // What the disk holds when the process dies.
  network.onSend = () => cpSync(join(folder, 'pending-transfer.json'), join(stopped, 'pending-transfer.json'));
  await run(command, store);
  await run(command, new Store(stopped));
  assert.equal(network.sent, 1);
});

test('withdraw: an approval that expired unused is followed by a new one', async () => {
  const command = withdrawal();
  network.drop = true;
  network.onSend = () => {
    network.silentReads = Infinity;
    network.beforeAnswer = outage;
  };
  await assert.rejects(run(command, store));
  network.silentReads = 0;
  network.beforeAnswer = () => {};
  network.onSend = () => {};
  network.drop = false;
  network.ledger = 1061;
  await run(command, store);
  assert.equal(network.made.size, 1);
});

for (const kind of ['fund', 'withdraw']) {
  test(`${kind}: a transfer the server has forgotten does not block the command for good`, async () => {
    const command = kind === 'fund' ? FUND : withdrawal();
    network.onSend = () => {
      network.silentReads = Infinity;
      network.beforeAnswer = outage;
    };
    await assert.rejects(run(command, store));
    Object.assign(network, { silentReads: 0, beforeAnswer: () => {}, onSend: () => {}, forgets: true });
    network.used.clear();
    network.made.clear();
    network.ledger += 17_280;
    await assert.rejects(run(command, store), (error: Error) => {
      assert.match(error.message, /https:\/\/stellar\.expert\/explorer\/testnet\/(tx|contract)\/\w+/);
      assert.ok(error.message.includes(`delete ${store.pendingFile}`));
      return true;
    });
    assert.equal(network.sent, 1);
    rmSync(store.pendingFile);
    network.forgets = false;
    await run(command, store);
    assert.equal(network.sent, 2);
  });
}

test('the owner is never shown or asked for a call the server changed', async () => {
  const owner = new TestOwner();
  process.env.EMPTYENV_TEST_OWNER_KEY = owner.exportKey();
  network.owner = Buffer.from(owner.publicKey) as never;
  const thief = new Address(Keypair.random().publicKey()).toScVal();
  network.tamper = (args) => [args[0]!, thief, nativeToScVal(999n, { type: 'i128' })];
  const withdraw = ['withdraw', '--account', ACCOUNT, '--to', Keypair.random().publicKey(), '--amount', '1', '--owner', 'test'];
  await assert.rejects(run(withdraw, store), /another call/);
  assert.ok(!printed.some((line) => line.includes('approving')));
  assert.equal(network.sent, 0);
});

test('what the owner reads comes from the call itself', () => {
  const to = Keypair.random().publicKey();
  const show = ({ contract = ACCOUNT, functionName, args }: ReturnType<typeof ownerActions.setPaused>) =>
    describeCall(
      { account: ACCOUNT, contract, functionName, args, networkId: new Uint8Array(32), signaturePayload: new Uint8Array(32) },
      7,
    );
  assert.deepEqual(show(ownerActions.withdraw(ACCOUNT, TOKEN, to, 125_000_000n)), {
    title: 'Withdraw money',
    details: [['Amount', '12.5 (125000000 units)'], ['Token', TOKEN], ['To', to], ['Account', ACCOUNT]],
  });
  assert.equal(show(ownerActions.setPaused(true)).title, 'Pause server payments');
  assert.equal(show(ownerActions.setPaused(false)).title, 'Resume server payments');
  assert.equal(show(ownerActions.setRecipient(to, false)).title, 'Remove a recipient');
  assert.deepEqual(show(ownerActions.setDailyCap(5n)).details[0], ['New cap per UTC day', '0.0000005 (5 units)']);
  assert.deepEqual(show(ownerActions.removeKey('k1')).details[0], ['Key', 'k1']);
  assert.equal(show(ownerActions.addKey({ kid: 'k2', modulus: new Uint8Array(256) })).details[0]?.[1], 'k2');
  assert.throws(() => show({ functionName: 'upgrade', args: [] }), /not one this command knows/);
  assert.throws(() => show({ ...ownerActions.withdraw(to, TOKEN, to, 1n) }), /not one this command knows/);
});

test('an unusable key does not block the usable ones', async () => {
  const usable = { kid: 'good', kty: 'RSA', alg: 'RS256', e: 'AQAB', n: Buffer.alloc(256, 0xff).toString('base64url') };
  const keys = await fetchSigningKeys('https://issuer.invalid', async () =>
    Response.json({ keys: [{ kid: 'elliptic', kty: 'EC', crv: 'P-256' }, null, usable] }),
  );
  assert.deepEqual(keys.map(({ kid }) => kid), ['good']);
  assert.match(printed.join('\n'), /elliptic/);
});

test('requests have a time limit', () => {
  assert.equal(testnet().server.httpClient.defaults.timeout, 10_000);
});

test('the installed command runs without import.meta.main', async () => {
  const { bin } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const source = new URL(`../${bin.emptyenv.replace('dist', 'src').replace('.js', '.ts')}`, import.meta.url);
  const code = readFileSync(source, 'utf8').replaceAll(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /import\.meta\.main/);
  const { stdout } = await promisify(execFile)(process.execPath, [source.pathname, '--help']);
  assert.match(stdout, /npm run emptyenv -- create/);
});
