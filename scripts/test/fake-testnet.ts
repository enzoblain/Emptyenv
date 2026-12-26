import { createPublicKey, verify } from 'node:crypto';
import { mock } from 'node:test';
import {
  Address,
  buildAuthorizationEntryPreimage,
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
import { callHash, readCall } from 'emptyenv';
import { accountAddress } from '../../cli/src/deployment.ts';
import type { Network } from '../../cli/src/network.ts';
import { isApprovedBy } from '../../cli/src/owner.ts';

const bytesOf = (value: unknown) => (value instanceof Uint8Array ? value : (value as { toBytes(): Uint8Array }).toBytes());

/** What the constructor received. */
interface Config {
  owner: Uint8Array;
  token: string;
  cap: bigint;
  recipients: string[];
  verifier: { issuer: string; project_id: string; keys: { kid: string; modulus: Uint8Array }[] };
}

/** The account said no. Without a code, the proof itself could not be read. */
class Refusal extends Error {
  readonly code: number | undefined;
  constructor(code?: number) {
    super('refused');
    this.code = code;
  }
}

/**
 * Testnet in memory, behind the methods of `rpc.Server`. It holds one Emptyenv
 * account whose checks are written again here in TypeScript, in the contract's
 * order, so that each case of the demo must be refused for its own reason.
 */
export class FakeTestnet {
  /** Codes of the refusals that this broken account forgets. */
  forgets = new Set<number>();
  /** Code that every account here is said to run. */
  wasm: Uint8Array = new Uint8Array();
  codeInstalled = true;
  uploaded: Uint8Array | undefined;
  /** Called before each answer; throws to simulate an outage. */
  beforeAnswer: (method: string) => void = () => {};
  /** Answers as if it had not received the latest transactions. */
  lags = false;
  /** Never checks who signed an owner's approval. */
  acceptsAnyOwner = false;
  /** Takes each transaction, but never says so. */
  losesAnswers = false;
  sent = 0;
  /** Accounts created. */
  deployed = 0;
  /** Issuer that the account says it trusts, instead of the one it checks. */
  statedIssuer: string | undefined;
  /** XLM of every ordinary account, in its smallest unit. */
  xlm = 100_000_000_000n;
  /** Daily cap, instead of the one that the account was created with. */
  cap: bigint | undefined;
  /** Someone sells USDC for XLM. */
  sellsUsdc = false;
  /** The latest ledger. */
  ledger = 1000;

  #accounts = new Set<string>();
  #config: Config | undefined;
  #account = '';
  #paused = false;
  #spent = 0n;
  #balances = new Map<string, bigint>();
  #nonce = 0n;
  #used = new Set<string>();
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
          .filter(({ from, ledger }) => from === this.#account && ledger >= startLedger && ledger < endLedger)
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
      return Address.fromScAddress(key.value.contract).toString() === this.#account ? [{}] : [];
    }
    return this.#used.has(key.value.key.toXdr('base64')) ? [{}] : [];
  }

  #simulate(transaction: Transaction) {
    const base = { id: '1', latestLedger: this.ledger, events: [], _parsed: true };
    try {
      const { retval, auth = [] } = this.#execute(transaction, false);
      return { ...base, transactionData: new SorobanDataBuilder(), minResourceFee: '100', result: { retval, auth } };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...base, error: 'HostError: Error(Auth, InvalidAction)', events: this.#events(error) };
    }
  }

  #send(transaction: Transaction) {
    this.sent += 1;
    const id = Buffer.from(transaction.hash()).toString('hex');
    const envelopeXdr = transaction.toEnvelope();
    const closed = { ledger: this.ledger, createdAt: Math.floor(Date.now() / 1000), envelopeXdr };
    // Only a purchase is not a call. Without a seller it fails on the ledger.
    if (transaction.operations[0]?.type !== 'invokeHostFunction') {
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
      this.#transactions.set(id, { ...closed, status: 'FAILED', diagnosticEventsXdr: this.#events(error) });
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
        const [owner, token, cap, recipients, verifier] = func.value.constructorArgs.map((arg) => scValToNative(arg));
        this.#account = account;
        this.#config = { owner, token, cap, recipients, verifier };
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
    const config = this.#config!;
    const values = args.map((arg) => scValToNative(arg));
    const symbol = (type: 'i128' | null): ['symbol', 'i128' | null] => ['symbol', type];
    switch (name) {
      case 'rules':
        return {
          retval: nativeToScVal(
            {
              owner: config.owner,
              token: new Address(config.token),
              daily_cap: this.cap ?? config.cap,
              paused: this.#paused,
              spent_today: this.#spent,
            },
            { type: { owner: symbol(null), token: symbol(null), daily_cap: symbol('i128'), paused: symbol(null), spent_today: symbol('i128') } },
          ),
        };
      case 'identity':
        return { retval: nativeToScVal([this.statedIssuer ?? config.verifier.issuer, config.verifier.project_id]) };
      case 'is_recipient':
        return { retval: xdr.ScVal.scvBool(config.recipients.includes(values[0])) };
      case 'signing_key': {
        const key = config.verifier.keys.find(({ kid }) => kid === values[0]);
        return { retval: nativeToScVal({ modulus: key?.modulus }, { type: { modulus: symbol(null) } }) };
      }
      case 'symbol':
        return { retval: xdr.ScVal.scvString('native') };
      case 'balance':
        return { retval: nativeToScVal(this.#balances.get(values[0]) ?? 0n, { type: 'i128' }) };
    }
    const fromAccount = name !== 'transfer' || values[0] === this.#account;
    if (fromAccount && auth.length === 0) return { retval: xdr.ScVal.scvVoid(), auth: [this.#unsigned(call)] };
    const used = fromAccount ? this.#checkAuth(auth[0]!, name, values) : [];
    if (commit) {
      for (const key of used) this.#used.add(key);
      if (name === 'set_paused') this.#paused = values[0];
      if (name === 'transfer') {
        const [from, to, amount] = values;
        this.#balances.set(from, (this.#balances.get(from) ?? 0n) - amount);
        this.#balances.set(to, (this.#balances.get(to) ?? 0n) + amount);
        if (fromAccount) this.#spent += amount;
      }
    }
    return { retval: xdr.ScVal.scvVoid() };
  }

  #unsigned(call: xdr.InvokeContractArgs): xdr.SorobanAuthorizationEntry {
    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: new Address(this.#account).toScAddress(),
          nonce: (this.#nonce += 1n),
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
        subInvocations: [],
      }),
    });
  }

  /** The contract's `__check_auth`. Returns the ledger keys that it uses up. */
  #checkAuth(entry: xdr.SorobanAuthorizationEntry, name: string, [, to, amount]: any[]): string[] {
    const config = this.#config!;
    const { credentials } = entry;
    if (credentials.type !== 'sorobanCredentialsAddressV2') throw new Error('unexpected credentials');
    const { nonce, signatureExpirationLedger, signature } = credentials.value;
    const preimage = buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, Networks.TESTNET);
    const wanted = callHash(readCall(preimage, hash(preimage.toXdr()), this.#account));
    const nonceKey = xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })).toXdr('base64');
    const [kind, proof] = [scValToNative(signature)].flat();

    if (kind === 'Owner') {
      const { authenticator_data: authenticatorData, client_data: clientData, signature: approval } = proof;
      const assertion = { authenticatorData, clientData, signature: approval };
      const { challenge } = JSON.parse(Buffer.from(clientData).toString());
      this.#refuse(30, challenge !== Buffer.from(wanted).toString('base64url'));
      // The host stops on a wrong signature, without a code of the contract.
      if (!this.acceptsAnyOwner && !isApprovedBy(config.owner, assertion)) throw new Refusal();
      return [nonceKey];
    }
    if (kind !== 'Server') throw new Refusal();
    this.#refuse(1, this.#paused);
    this.#refuse(3, name !== 'transfer');
    this.#refuse(6, !config.recipients.includes(to));
    this.#refuse(7, this.#spent + amount > (this.cap ?? config.cap));
    this.#checkToken(Buffer.from(proof).toString(), Buffer.from(wanted).toString('hex'), config);
    this.#refuse(8, this.#used.has(nonceKey));
    return [nonceKey, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Used'), xdr.ScVal.scvBytes(wanted)]).toXdr('base64')];
  }

  #checkToken(token: string, audience: string, { verifier }: Config): void {
    const [header, payload, signature] = token.split('.');
    if (!header || !payload || !signature) throw new Refusal(10);
    const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
    const trusted = verifier.keys.find((key) => key.kid === kid);
    if (!trusted) throw new Refusal(12);
    const key = createPublicKey({
      key: { kty: 'RSA', n: Buffer.from(trusted.modulus).toString('base64url'), e: 'AQAB' },
      format: 'jwk',
    });
    this.#refuse(14, !verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url')));
    const text = Buffer.from(payload, 'base64url').toString();
    const claims = JSON.parse(text);
    const repeated = text.split('"environment":').length > 2;
    this.#refuse(10, repeated || typeof claims.exp !== 'number');
    this.#refuse(17, claims.project_id !== verifier.project_id);
    this.#refuse(18, claims.environment !== 'production');
    this.#refuse(16, claims.aud !== audience);
    this.#refuse(19, claims.exp <= Date.now() / 1000);
  }

  #refuse(code: number, wrong: boolean): void {
    if (wrong && !this.forgets.has(code)) throw new Refusal(code);
  }

  #events({ code }: Refusal): xdr.DiagnosticEvent[] {
    if (code === undefined) return [];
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
                new Address(this.#account).toScVal(),
                xdr.ScVal.scvError(xdr.ScError.sceContract(code)),
              ]),
            }),
          ),
        }),
      }),
    ];
  }
}

