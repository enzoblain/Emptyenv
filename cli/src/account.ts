import { createHash, randomBytes } from 'node:crypto';
import { Address, type Keypair, nativeToScVal, Operation, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  accountSigner,
  AuthorizedCall,
  type AuthorizedCallDetails,
  EmptyenvError,
  type Receipt,
} from 'emptyenv';
import { CliError } from './failure.ts';
import type { SigningKey } from './issuer.ts';
import { follow, formatAmount, type Network, read, RejectedError, submit } from './network.ts';
import { type Owner, ownerProof, type Request } from './owner.ts';
import type { Store } from './store.ts';

/**
 * SHA-256 of the contract code already on testnet, built from `soroban/`. See
 * `docs/testnet.md`.
 */
export const CONTRACT_CODE = '52c18ff93d3394a94c398f497729592b70ef85ce033ece3c6950f51aeb7cbed3';

/** What the constructor of the account fixes. */
export interface AccountConfig {
  owner: Uint8Array;
  token: string;
  /** In the token's smallest unit, per UTC day. */
  dailyCap: bigint;
  recipients: string[];
  issuer: string;
  projectId: string;
  keys: SigningKey[];
  /** Seconds before a key added later is trusted. */
  keyDelay: bigint;
}

/** Current rules, as the contract returns them. */
export interface Rules {
  daily_cap: bigint;
  owner: Uint8Array;
  paused: boolean;
  spent_today: bigint;
  token: string;
}

const address = (value: string) => new Address(value).toScVal();
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' });
const text = (value: string) => nativeToScVal(value, { type: 'string' });
const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(value);
/** The contract expects the names of a struct in alphabetical order. */
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name]! })),
  );
const signingKey = ({ kid, modulus }: SigningKey) => struct({ kid: text(kid), modulus: bytes(modulus) });

/** Encodes the arguments of `__constructor`, in its order. */
export function constructorArgs(config: AccountConfig): xdr.ScVal[] {
  return [
    bytes(config.owner),
    address(config.token),
    i128(config.dailyCap),
    xdr.ScVal.scvVec(config.recipients.map(address)),
    struct({
      issuer: text(config.issuer),
      key_delay: u64(config.keyDelay),
      keys: xdr.ScVal.scvVec(config.keys.map(signingKey)),
      project_id: text(config.projectId),
    }),
  ];
}

/**
 * Deploys an account, then reads it back.
 *
 * @param deployer - pays for the deployment and keeps no right over the account
 * @param wasm - contract code to upload; the code already on testnet by default
 * @throws {CliError} if the deployment fails or the account differs from `config`
 */
export async function deployAccount(
  network: Network,
  deployer: Keypair,
  config: AccountConfig,
  wasm?: Uint8Array,
): Promise<{ account: string; hash: string }> {
  const code = wasm
    ? (await submit(network, deployer, Operation.uploadContractWasm({ wasm }))).value
    : xdr.ScVal.scvBytes(Buffer.from(CONTRACT_CODE, 'hex'));
  const { value, hash } = await submit(
    network,
    deployer,
    Operation.createCustomContract({
      address: new Address(deployer.publicKey()),
      wasmHash: scValToNative(code!) as Uint8Array,
      salt: randomBytes(32),
      constructorArgs: constructorArgs(config),
    }),
  );
  const account = String(scValToNative(value!));
  await checkAccount(network, account, config);
  return { account, hash };
}

async function checkAccount(network: Network, account: string, config: AccountConfig): Promise<void> {
  const rules = await readRules(network, account);
  const identity = await read(network, account, 'identity');
  const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(b);
  const checks = [
    same(rules.owner, config.owner),
    rules.token === config.token,
    rules.daily_cap === config.dailyCap,
    !rules.paused,
    JSON.stringify(identity) === JSON.stringify([config.issuer, config.projectId]),
  ];
  for (const recipient of config.recipients) checks.push(await isRecipient(network, account, recipient));
  for (const { kid, modulus } of config.keys) {
    const key = (await readKey(network, account, kid)) as { modulus: Uint8Array } | null;
    checks.push(key !== null && same(key.modulus, modulus));
  }
  if (checks.includes(false)) {
    throw new CliError(`Account ${account} does not have the requested settings. Do not send money to it.`);
  }
}

export async function readRules(network: Network, account: string): Promise<Rules> {
  return (await read(network, account, 'rules')) as Rules;
}

export async function readIdentity(network: Network, account: string): Promise<[issuer: string, project: string]> {
  return (await read(network, account, 'identity')) as [string, string];
}

export async function isRecipient(network: Network, account: string, recipient: string): Promise<boolean> {
  return (await read(network, account, 'is_recipient', [address(recipient)])) as boolean;
}

/** Returns the trusted key, or null if `kid` is not registered. */
export async function readKey(network: Network, account: string, kid: string): Promise<unknown> {
  return (await read(network, account, 'signing_key', [text(kid)])) ?? null;
}

/** An action of the owner: only a call. The words come from {@link describeCall}. */
export interface OwnerAction {
  /** The called contract; the account itself by default. */
  contract?: string;
  functionName: string;
  args: xdr.ScVal[];
}

/** Every action of the owner this command knows. */
export const ownerActions = {
  setPaused: (paused: boolean): OwnerAction => ({
    functionName: 'set_paused',
    args: [xdr.ScVal.scvBool(paused)],
  }),
  setDailyCap: (cap: bigint): OwnerAction => ({ functionName: 'set_daily_cap', args: [i128(cap)] }),
  setRecipient: (recipient: string, allowed: boolean): OwnerAction => ({
    functionName: 'set_recipient',
    args: [address(recipient), xdr.ScVal.scvBool(allowed)],
  }),
  addKey: (key: SigningKey): OwnerAction => ({ functionName: 'add_key', args: [signingKey(key)] }),
  removeKey: (kid: string): OwnerAction => ({ functionName: 'remove_key', args: [text(kid)] }),
  withdraw: (account: string, token: string, to: string, amount: bigint): OwnerAction => ({
    contract: token,
    functionName: 'transfer',
    args: [address(account), address(to), i128(amount)],
  }),
};

/**
 * Says in words what a call does, from the very call that the owner's approval
 * covers. An unknown call is refused rather than shown vaguely.
 *
 * @param decimals - of the account's token; the exact number of units is shown
 *   too, because this value comes from the network
 * @throws {CliError} if the call is not one of {@link ownerActions}
 */
export function describeCall(call: AuthorizedCallDetails, decimals: number): Request {
  const args = call.args.map((arg) => scValToNative(arg));
  const units = (value: bigint) => `${formatAmount(value, decimals)} (${value} units)`;
  const describe = (title: string, ...details: [string, string][]): Request => ({
    title,
    details: [...details, ['Account', call.account]],
  });
  if (call.contract !== call.account) {
    const [from, to, amount] = args;
    if (call.functionName === 'transfer' && args.length === 3 && from === call.account) {
      return describe('Withdraw money', ['Amount', units(amount)], ['Token', call.contract], ['To', String(to)]);
    }
  } else {
    const [value, allowed] = args;
    switch (call.functionName) {
      case 'set_paused':
        return value
          ? describe('Pause server payments', ['Effect', 'The server cannot pay until you resume'])
          : describe('Resume server payments', ['Effect', 'The server can pay, within the rules']);
      case 'set_daily_cap':
        return describe('Change the daily cap', ['New cap per UTC day', units(value)]);
      case 'set_recipient':
        return describe(allowed ? 'Allow a recipient' : 'Remove a recipient', ['Recipient', String(value)]);
      case 'add_key':
        return describe(
          'Trust a new issuer key',
          ['Key', String(value.kid)],
          ['SHA-256 of its modulus', createHash('sha256').update(value.modulus).digest('hex')],
        );
      case 'remove_key':
        return describe('Stop trusting an issuer key', ['Key', String(value)]);
    }
  }
  throw new CliError('The call to approve is not one this command knows. Nothing was signed.');
}

/**
 * Has the owner approve an action, without sending it.
 *
 * @param note - shown with the call, for what the call itself does not say
 */
export function prepareOwnerAction(
  network: Network,
  feeKey: Keypair,
  account: string,
  owner: Owner,
  { contract = account, functionName, args }: OwnerAction,
  decimals: number,
  note?: string,
): Promise<AuthorizedCall> {
  const from = accountSigner(account, async (hash, call) => {
    const { title, details } = describeCall(call, decimals);
    return ownerProof(await owner.approve(hash, { title, details: note ? [...details, ['Note', note]] : details }));
  });
  return AuthorizedCall.create({ ...network, feeKey, from, contract, functionName, args });
}

/**
 * Has the owner approve an action, then sends it. If the result is unclear, it
 * waits until the approval is used or dead: running the command again then
 * never does the same thing twice.
 *
 * @throws {EmptyenvError}
 */
export async function runOwnerAction(
  ...parameters: Parameters<typeof prepareOwnerAction>
): Promise<Receipt> {
  const call = await prepareOwnerAction(...parameters);
  try {
    return await call.submit();
  } catch (error) {
    if (!(error instanceof EmptyenvError) || !(error.kind === 'uncertain' || error.hash)) throw error;
    console.error(`${error.message}\nWaiting until this approval is used or expires, about five minutes at most.`);
    const receipt = await call.settle();
    if (receipt) return receipt;
    throw error.kind === 'uncertain'
      ? new CliError('The approval expired unused: nothing was changed. Run the command again.')
      : error;
  }
}

/**
 * Proves that the account accepts its owner, before it holds money: with a
 * wrong key, funds could only leave as server payments. Sends nothing.
 *
 * @throws {EmptyenvError} if the account refuses the owner
 */
export async function checkOwner(
  network: Network,
  feeKey: Keypair,
  account: string,
  owner: Owner,
): Promise<void> {
  const call = await prepareOwnerAction(
    network,
    feeKey,
    account,
    owner,
    // Harmless even if it were sent: a new account is not paused.
    ownerActions.setPaused(false),
    0,
    'Checks that the passkey controls the account. It is tested, not sent.',
  );
  await call.simulate();
}

/**
 * Sends tokens from the fee key to an account. A transfer whose result was
 * unknown is followed first, in this run or a later one, so that asking again
 * never sends the same money twice.
 *
 * @returns the transaction that made the transfer
 * @throws {CliError} if it fails, or if its result is still unknown
 */
export async function fundAccount(
  network: Network,
  store: Store,
  from: Keypair,
  account: string,
  token: string,
  amount: bigint,
): Promise<string> {
  const pending = store.pending();
  if (pending) {
    console.error(`An earlier transfer had no known result. Looking for ${pending.hash}.`);
    const made = await settled(store, () => follow(network.server, pending)).catch((error) => {
      // It failed, so it moved nothing.
      if (error instanceof RejectedError) return undefined;
      throw error;
    });
    const same = pending.account === account && pending.token === token && pending.amount === String(amount);
    console.error(made ? 'It was made.' : 'It was not made and never will be.');
    if (made && same) {
      console.error('Nothing was sent again. To send more, run the command once more.');
      return pending.hash;
    }
  }
  const { hash } = await settled(store, () =>
    submit(
      network,
      from,
      Operation.invokeContractFunction({
        contract: token,
        function: 'transfer',
        args: [address(from.publicKey()), address(account), i128(amount)],
      }),
      {
        contract: 'token',
        onSend: (sent) => store.savePending({ ...sent, account, token, amount: String(amount) }),
      },
    ),
  );
  return hash;
}

/** Forgets the pending transfer once its result is known, and only then. */
async function settled<T>(store: Store, work: () => Promise<T>): Promise<T> {
  try {
    const result = await work();
    store.clearPending();
    return result;
  } catch (error) {
    if (error instanceof RejectedError) store.clearPending();
    throw error;
  }
}
