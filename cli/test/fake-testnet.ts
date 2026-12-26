/** Testnet in memory, for the commands that reach the network. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import {
  Account,
  Address,
  Asset,
  buildAuthorizationEntryPreimage,
  contract,
  hash as sha256,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { callHash, readCall } from 'emptyenv';
import { isApprovedBy } from '../src/owner.ts';
import { TestOwner } from '../src/test-keys.ts';

export const ACCOUNT = 'CA7JTFXBKSO5KYMWRLBDYLNDKLGGJAHXYBVAUFNC5BJSIVBWCHZFY24K';
export const TOKEN = Asset.native().contractId(Networks.TESTNET);
const now = () => Math.floor(Date.now() / 1000);
const WRONG_TYPE = 'HostError: Error(Value, UnexpectedType)';
const symbol = (type: 'i128' | null = null): ['symbol', 'i128' | null] => ['symbol', type];
const bytesOf = (value: unknown) => (value instanceof Uint8Array ? value : (value as { toBytes(): Uint8Array }).toBytes());

export const outage = () => {
  throw new Error('socket closed');
};

/** The interface that the contract's own code declares. */
const SPEC = contract.Spec.fromWasm(readFileSync(new URL('../../contracts/emptyenv_account.wasm', import.meta.url)));
type Input = ReturnType<typeof SPEC.getFunc>['inputs'][number]['type'];
const [ADDRESS] = inputs('is_recipient');
const [AMOUNT] = inputs('set_daily_cap');
/** The functions of the token that the command calls. They are not in that code. */
const TOKEN_INPUTS: Record<string, Input[]> = {
  balance: [ADDRESS!],
  decimals: [],
  transfer: [ADDRESS!, ADDRESS!, AMOUNT!],
};

function inputs(functionName: string): Input[] {
  return SPEC.getFunc(functionName).inputs.map(({ type }) => type);
}

/**
 * Whether the arguments have the types that the function declares: once decoded,
 * a string looks like an address, and a `u64` like an `i128`.
 */
function wellTyped(args: xdr.ScVal[], types: Input[]): boolean {
  try {
    return (
      args.length === types.length &&
      args.every((arg, index) => SPEC.nativeToScVal(scValToNative(arg), types[index]!).toXdr('base64') === arg.toXdr('base64'))
    );
  } catch {
    return false;
  }
}

/** A contract call, with its arguments as JavaScript values. */
export interface Call {
  contract: string;
  functionName: string;
  args: unknown[];
}

/** Replaces the RPC server of the whole command. It holds one Emptyenv account. */
export class FakeTestnet {
  ledger = 1000;
  accountExists = true;
  /** Result of each transaction that the ledger holds. */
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
  /** Refuses each transaction with this status instead of taking it. */
  refusal: 'ERROR' | 'TRY_AGAIN_LATER' | undefined;
  /** Includes each transaction, but as a failed one. */
  fails = false;
  simulationError: string | undefined;
  /** Changes the call that the simulation asks to authorize. */
  tamper = (args: xdr.ScVal[]) => args;

  /** What the account and its token answer. A creation replaces the account's part. */
  owner = new Uint8Array(65).fill(4);
  paused = false;
  token = TOKEN;
  dailyCap = 1n;
  spentToday = 0n;
  identity = ['https://test-issuer.invalid/emptyenv', 'prj_test'];
  recipients = new Set<string>();
  keys = new Map<string, Uint8Array>();
  decimals = 7;
  balances = new Map<string, bigint>();

  /** Calls that were sent, in order. */
  calls: Call[] = [];
  /** Approved calls that were only simulated, in order. */
  tried: Call[] = [];
  /** The code and the constructor arguments of each account created. */
  created: { code: string; args: unknown[] }[] = [];
  /** Contract code that was uploaded. */
  uploaded: Uint8Array[] = [];
  /** Changes the account just after its creation. */
  onCreate: () => void = () => {};
  /** The account accepts no approval, not even its owner's. */
  refusesOwner = false;

  install() {
    const server = rpc.Server.prototype as unknown as Record<string, (...args: never[]) => unknown>;
    const returned = new Map<string, xdr.ScVal>();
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
    mock.method(server, 'simulateTransaction', async (tx: Transaction) => this.#simulate(tx));
    mock.method(server, 'sendTransaction', async (tx: Transaction) => {
      this.sent += 1;
      const hash = Buffer.from(tx.hash()).toString('hex');
      if (this.refusal) return { status: this.refusal, hash };
      if (this.fails) {
        this.made.set(hash, 'FAILED');
      } else if (!this.drop) {
        this.made.set(hash, 'SUCCESS');
        returned.set(hash, this.#include(tx));
      }
      this.onSend();
      return { status: 'PENDING', hash };
    });
    mock.method(server, 'getTransaction', async (hash: string) => {
      this.beforeAnswer();
      return {
        status: this.made.get(hash) ?? 'NOT_FOUND',
        returnValue: returned.get(hash),
        latestLedgerCloseTime: now() + 3600,
        oldestLedgerCloseTime: this.forgets ? now() + 3600 : now() - 86_400,
      };
    });
  }

  /** Gives the account to a new software owner, whose key is in the environment. */
  useTestOwner(): TestOwner {
    const owner = new TestOwner();
    process.env.EMPTYENV_TEST_OWNER_KEY = owner.exportKey();
    this.owner = new Uint8Array(owner.publicKey);
    return owner;
  }

  #simulate(tx: Transaction) {
    const base = { id: '1', latestLedger: this.ledger, events: [], _parsed: true };
    const answer = (retval: xdr.ScVal, auth: xdr.SorobanAuthorizationEntry[] = []) => ({
      ...base,
      transactionData: new SorobanDataBuilder(),
      minResourceFee: '100',
      result: { auth, retval },
    });
    const { func, auth = [] } = invocation(tx);
    if (func.type === 'hostFunctionTypeUploadContractWasm') return answer(xdr.ScVal.scvBytes(sha256(bytesOf(func.value))));
    if (func.type === 'hostFunctionTypeCreateContractV2') {
      if (!wellTyped([...func.value.constructorArgs], inputs('__constructor'))) return { ...base, error: WRONG_TYPE };
      return answer(new Address(ACCOUNT).toScVal());
    }
    assert.ok(func.type === 'hostFunctionTypeInvokeContract');
    const call = readable(func.value);
    const types = call.contract === ACCOUNT ? inputs(call.functionName) : TOKEN_INPUTS[call.functionName];
    if (!types || !wellTyped([...func.value.args], types)) return { ...base, error: WRONG_TYPE };
    const value = this.#read(call);
    if (value) return answer(value);
    if (this.simulationError) return { ...base, error: this.simulationError };
    if (call.functionName === 'transfer' && call.args[0] !== ACCOUNT) return answer(xdr.ScVal.scvVoid());
    const [approval] = auth;
    if (!approval) return answer(xdr.ScVal.scvVoid(), [this.#unsigned(func.value)]);
    if (!this.#accepts(approval)) return { ...base, error: 'HostError: Error(Auth, InvalidAction)' };
    this.tried.push(call);
    return answer(xdr.ScVal.scvVoid());
  }

  /** Answers a function that only reads, of the contract that has it. */
  #read({ contract, functionName, args }: Call): xdr.ScVal | undefined {
    const [argument] = args as string[];
    switch (`${contract === this.token ? 'token' : contract === ACCOUNT ? 'account' : 'nothing'}.${functionName}`) {
      case 'token.decimals':
        return xdr.ScVal.scvU32(this.decimals);
      case 'token.balance':
        return nativeToScVal(this.balances.get(argument!) ?? 0n, { type: 'i128' });
      case 'account.rules':
        return nativeToScVal(
          {
            owner: this.owner,
            paused: this.paused,
            token: new Address(this.token),
            daily_cap: this.dailyCap,
            spent_today: this.spentToday,
          },
          { type: { owner: symbol(), paused: symbol(), token: symbol(), daily_cap: symbol('i128'), spent_today: symbol('i128') } },
        );
      case 'account.identity':
        return nativeToScVal(this.identity);
      case 'account.is_recipient':
        return xdr.ScVal.scvBool(this.recipients.has(argument!));
      case 'account.signing_key': {
        const modulus = this.keys.get(argument!);
        return modulus ? nativeToScVal({ modulus }, { type: { modulus: symbol() } }) : xdr.ScVal.scvVoid();
      }
      default:
        return undefined;
    }
  }

  /** Takes a transaction into the ledger, and returns what its operation returns. */
  #include(tx: Transaction): xdr.ScVal {
    const { func, auth = [] } = invocation(tx);
    if (func.type === 'hostFunctionTypeUploadContractWasm') {
      const wasm = bytesOf(func.value);
      this.uploaded.push(wasm);
      return xdr.ScVal.scvBytes(sha256(wasm));
    }
    if (func.type === 'hostFunctionTypeCreateContractV2') {
      const { executable, constructorArgs } = func.value;
      assert.ok(executable.type === 'contractExecutableWasm');
      const args = constructorArgs.map((arg) => scValToNative(arg));
      this.created.push({ code: Buffer.from(bytesOf(executable.value)).toString('hex'), args });
      const [owner, token, dailyCap, recipients, { issuer, project_id: project, keys }] = args;
      Object.assign(this, { owner: new Uint8Array(owner), token, dailyCap, identity: [issuer, project] });
      this.recipients = new Set(recipients);
      this.keys = new Map(keys.map(({ kid, modulus }: { kid: string; modulus: Uint8Array }) => [kid, modulus]));
      this.onCreate();
      return new Address(ACCOUNT).toScVal();
    }
    assert.ok(func.type === 'hostFunctionTypeInvokeContract');
    this.calls.push(readable(func.value));
    const credentials = auth[0]?.credentials;
    if (credentials?.type === 'sorobanCredentialsAddressV2') {
      assert.ok(this.#accepts(auth[0]!), 'sent with a wrong approval');
      const { nonce } = credentials.value;
      this.used.add(xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })).toXdr('base64'));
    }
    return xdr.ScVal.scvVoid();
  }

  /** Whether the owner approved this very call, as the contract checks it. */
  #accepts(entry: xdr.SorobanAuthorizationEntry): boolean {
    const { credentials } = entry;
    if (this.refusesOwner || credentials.type !== 'sorobanCredentialsAddressV2') return false;
    const { signature, signatureExpirationLedger } = credentials.value;
    const [kind, proof] = [scValToNative(signature)].flat();
    if (kind !== 'Owner') return false;
    const preimage = buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, Networks.TESTNET);
    const wanted = callHash(readCall(preimage, sha256(preimage.toXdr()), ACCOUNT));
    const assertion = { authenticatorData: proof.authenticator_data, clientData: proof.client_data, signature: proof.signature };
    const { challenge } = JSON.parse(Buffer.from(assertion.clientData).toString());
    return challenge === Buffer.from(wanted).toString('base64url') && isApprovedBy(this.owner, assertion);
  }

  #unsigned({ contractAddress, functionName, args }: xdr.InvokeContractArgs): xdr.SorobanAuthorizationEntry {
    return new xdr.SorobanAuthorizationEntry({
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
          new xdr.InvokeContractArgs({ contractAddress, functionName, args: this.tamper([...args]) }),
        ),
        subInvocations: [],
      }),
    });
  }
}

function invocation(tx: Transaction) {
  const [operation] = tx.operations;
  assert.ok(operation?.type === 'invokeHostFunction');
  return operation;
}

function readable({ contractAddress, functionName, args }: xdr.InvokeContractArgs): Call {
  return {
    contract: Address.fromScAddress(contractAddress).toString(),
    functionName: functionName.toString(),
    args: args.map((arg) => scValToNative(arg)),
  };
}
