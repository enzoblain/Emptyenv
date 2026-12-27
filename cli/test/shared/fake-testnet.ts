import { mock } from 'node:test';
import {
  Address,
  hash,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { toHex } from 'emptyenv';
import { accountAddress } from '../../src/deployment.ts';
import type { Network } from '../../src/network.ts';
import { bytesOf, unsignedEntry } from '../fake-contract.ts';
import { FakeAccount, Refusal } from './fake-account.ts';

/**
 * Testnet in memory, behind the methods of `rpc.Server`: ordinary accounts, one
 * token, one Emptyenv account, and the transactions that change them.
 */
export class FakeTestnet {
  /** The only Emptyenv account. A new one takes its place. */
  readonly account = new FakeAccount();
  /** Code that every account here is said to run. */
  wasm: Uint8Array = new Uint8Array();
  codeInstalled = true;
  uploaded: Uint8Array | undefined;
  /** Called before each answer; throws to simulate an outage. */
  beforeAnswer: (method: string) => void = () => {};
  /** Answers as if it had not received the latest transactions. */
  lags = false;
  /** Takes each transaction, but never says so. */
  losesAnswers = false;
  sent = 0;
  /** Purchases of USDC that were sent. */
  purchases = 0;
  /** Accounts created. */
  deployed = 0;
  /** XLM of every ordinary account, in its smallest unit. */
  xlm = 100_000_000_000n;
  /** Token balance of the Emptyenv account, instead of what it received and paid. */
  accountBalance: bigint | undefined;
  /** Someone sells USDC for XLM. */
  sellsUsdc = false;
  /** The latest ledger. */
  ledger = 1000;

  #accounts = new Set<string>();
  #balances = new Map<string, bigint>();
  #nonce = 0n;
  #transactions = new Map<string, Record<string, unknown>>();
  #transfers: { from: string; amount: xdr.ScVal; txHash: string; ledger: number }[] = [];

  install(): void {
    const methods: Record<string, (...args: any[]) => unknown> = {
      fundAddress: (address: string) => this.#accounts.add(address),
      getLedgerEntries: (...keys: xdr.LedgerKey[]) => ({
        latestLedger: this.ledger,
        entries: keys.flatMap((key) => this.#entry(key)),
      }),
      simulateTransaction: (transaction: Transaction) => this.#simulate(transaction),
      sendTransaction: (transaction: Transaction) => this.#send(transaction),
      getTransaction: (id: string) => ({
        // Far ahead: a transaction that is not here never will be.
        latestLedgerCloseTime: Math.floor(Date.now() / 1000) + 3600,
        oldestLedgerCloseTime: 0,
        ...((!this.lags && this.#transactions.get(id)) || { status: 'NOT_FOUND' }),
      }),
      getLatestLedger: () => ({ sequence: this.ledger }),
      // Transfers of the account only, whatever the filter: nothing else asks.
      getEvents: ({ startLedger, endLedger = Infinity }: { startLedger: number; endLedger?: number }) => ({
        latestLedger: this.ledger,
        events: this.#transfers
          .filter(({ from, ledger }) => from === this.account.address && ledger >= startLedger && ledger < endLedger)
          .map(({ amount, txHash }) => ({ value: amount, txHash, ledgerClosedAt: '2026-01-01T00:00:00Z' })),
      }),
      getContractWasmByContractId: () => this.uploaded ?? this.wasm,
    };
    for (const [name, answer] of Object.entries(methods)) {
      mock.method(rpc.Server.prototype as any, name, async (...args: unknown[]) => {
        this.beforeAnswer(name);
        return answer(...args);
      });
    }
  }

  #entry(key: xdr.LedgerKey): object[] {
    if (key.type === 'account') {
      const { accountId } = key.value;
      const address = StrKey.encodeEd25519PublicKey(accountId.value.toBytes());
      return this.#accounts.has(address) ? [{ val: { type: 'account', value: { seqNum: 1n, balance: this.xlm } } }] : [];
    }
    if (key.type === 'contractCode') return this.codeInstalled ? [{}] : [];
    if (key.type !== 'contractData') return [];
    if (key.value.key.type === 'scvLedgerKeyContractInstance') {
      return Address.fromScAddress(key.value.contract).toString() === this.account.address ? [{}] : [];
    }
    return this.account.hasUsed(key.value.key.toXdr('base64')) ? [{}] : [];
  }

  #simulate(transaction: Transaction) {
    const base = { id: '1', latestLedger: this.ledger, events: [], _parsed: true };
    try {
      const { retval, auth = [] } = this.#execute(transaction, false);
      return { ...base, transactionData: new SorobanDataBuilder(), minResourceFee: '100', result: { retval, auth } };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...base, error: 'HostError: Error(Auth, InvalidAction)', events: this.account.events(error) };
    }
  }

  #send(transaction: Transaction) {
    this.sent += 1;
    const id = toHex(transaction.hash());
    const envelopeXdr = transaction.toEnvelope();
    const closed = { ledger: this.ledger, createdAt: Math.floor(Date.now() / 1000), envelopeXdr };
    // Only a purchase is not a call. Without a seller it fails on the ledger.
    if (transaction.operations[0]?.type !== 'invokeHostFunction') {
      this.purchases += 1;
      const bought = transaction.operations.find((operation) => operation.type === 'pathPaymentStrictReceive');
      if (this.sellsUsdc && bought) {
        const amount = BigInt(Math.round(Number(bought.destAmount) * 1e7));
        this.#balances.set(bought.destination, (this.#balances.get(bought.destination) ?? 0n) + amount);
      }
      this.#transactions.set(id, { ...closed, status: this.sellsUsdc ? 'SUCCESS' : 'FAILED' });
      if (this.losesAnswers) throw new Error('socket closed');
      return { status: 'PENDING', hash: id };
    }
    try {
      const { retval } = this.#execute(transaction, true);
      this.#transactions.set(id, { ...closed, status: 'SUCCESS', returnValue: retval });
      const [operation] = transaction.operations;
      if (operation?.type === 'invokeHostFunction' && operation.func.type === 'hostFunctionTypeInvokeContract') {
        const { functionName, args } = operation.func.value;
        if (functionName.toString() === 'transfer') {
          this.#transfers.push({ from: scValToNative(args[0]!), amount: args[2]!, txHash: id, ledger: this.ledger });
        }
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      this.#transactions.set(id, { ...closed, status: 'FAILED', diagnosticEventsXdr: this.account.events(error) });
    }
    if (this.losesAnswers) throw new Error('socket closed');
    return { status: 'PENDING', hash: id };
  }

  #execute(transaction: Transaction, commit: boolean): { retval: xdr.ScVal; auth?: xdr.SorobanAuthorizationEntry[] } {
    // Read back from XDR, as the network would.
    const [operation] = TransactionBuilder.fromXDR(transaction.toEnvelope().toXdr('base64'), Networks.TESTNET).operations;
    if (operation?.type !== 'invokeHostFunction') throw new Error('unexpected operation');
    const { func, auth = [] } = operation;
    if (func.type === 'hostFunctionTypeUploadContractWasm') {
      const wasm = bytesOf(func.value);
      if (commit) {
        this.uploaded = wasm;
        this.codeInstalled = true;
      }
      return { retval: xdr.ScVal.scvBytes(hash(wasm)) };
    }
    if (func.type === 'hostFunctionTypeCreateContractV2') {
      const from = func.value.contractIdPreimage;
      if (from.type !== 'contractIdPreimageFromAddress') throw new Error('unexpected deployer');
      const { address, salt } = from.value;
      const deployer = Address.fromScAddress(address).toString();
      const account = accountAddress({ networkPassphrase: Networks.TESTNET } as Network, deployer, bytesOf(salt));
      if (commit) {
        this.deployed += 1;
        this.account.create(account, func.value.constructorArgs);
      }
      return { retval: new Address(account).toScVal() };
    }
    if (func.type !== 'hostFunctionTypeInvokeContract') throw new Error('unexpected function');
    const { functionName, args } = func.value;
    return this.#call(functionName.toString(), args, func.value, auth, commit);
  }

  #call(
    name: string,
    args: xdr.ScVal[],
    call: xdr.InvokeContractArgs,
    auth: readonly xdr.SorobanAuthorizationEntry[],
    commit: boolean,
  ): { retval: xdr.ScVal; auth?: xdr.SorobanAuthorizationEntry[] } {
    const values = args.map((arg) => scValToNative(arg));
    if (name === 'symbol') return { retval: xdr.ScVal.scvString('native') };
    if (name === 'balance') {
      const stated = values[0] === this.account.address ? this.accountBalance : undefined;
      return { retval: nativeToScVal(stated ?? this.#balances.get(values[0]) ?? 0n, { type: 'i128' }) };
    }
    const answer = this.account.read(name, values);
    if (answer) return { retval: answer };
    const fromAccount = name !== 'transfer' || values[0] === this.account.address;
    if (fromAccount && auth.length === 0) {
      return { retval: xdr.ScVal.scvVoid(), auth: [unsignedEntry(this.account.address, (this.#nonce += 1n), call)] };
    }
    const used = fromAccount ? this.account.check(auth[0]!, name, values) : [];
    if (commit) {
      if (fromAccount) this.account.accept(name, values, used);
      if (name === 'transfer') {
        const [from, to, amount] = values;
        this.#balances.set(from, (this.#balances.get(from) ?? 0n) - amount);
        this.#balances.set(to, (this.#balances.get(to) ?? 0n) + amount);
      }
    }
    return { retval: xdr.ScVal.scvVoid() };
  }
}
