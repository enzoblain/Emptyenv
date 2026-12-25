import { randomBytes } from 'node:crypto';
import { Address, type Keypair, nativeToScVal, Operation, scValToNative, xdr } from '@stellar/stellar-sdk';
import { accountSigner, AuthorizedCall, type Receipt } from 'emptyenv';
import { CliError } from './failure.ts';
import type { SigningKey } from './issuer.ts';
import { type Network, read, submit } from './network.ts';
import { type Owner, ownerProof, type Request } from './owner.ts';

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

/** An action of the owner: a call and the words that describe it. */
export interface OwnerAction {
  request: Request;
  /** The called contract; the account itself by default. */
  contract?: string;
  functionName: string;
  args: xdr.ScVal[];
}

/** Every action of the owner this command knows. */
export const ownerActions = {
  setPaused: (paused: boolean): OwnerAction => ({
    request: {
      title: paused ? 'Pause server payments' : 'Resume server payments',
      details: [['Effect', paused ? 'The server cannot pay until you resume' : 'The server can pay again, within the rules']],
    },
    functionName: 'set_paused',
    args: [xdr.ScVal.scvBool(paused)],
  }),
  setDailyCap: (cap: bigint, shown: string): OwnerAction => ({
    request: { title: 'Change the daily cap', details: [['New cap per UTC day', shown]] },
    functionName: 'set_daily_cap',
    args: [i128(cap)],
  }),
  setRecipient: (recipient: string, allowed: boolean): OwnerAction => ({
    request: { title: allowed ? 'Allow a recipient' : 'Remove a recipient', details: [['Recipient', recipient]] },
    functionName: 'set_recipient',
    args: [address(recipient), xdr.ScVal.scvBool(allowed)],
  }),
  addKey: (key: SigningKey, issuer: string): OwnerAction => ({
    request: { title: 'Trust a new issuer key', details: [['Key', key.kid], ['Published by', issuer]] },
    functionName: 'add_key',
    args: [signingKey(key)],
  }),
  removeKey: (kid: string): OwnerAction => ({
    request: { title: 'Stop trusting an issuer key', details: [['Key', kid]] },
    functionName: 'remove_key',
    args: [text(kid)],
  }),
  withdraw: (account: string, token: string, to: string, amount: bigint, shown: string): OwnerAction => ({
    request: { title: 'Withdraw money', details: [['Amount', shown], ['Token', token], ['To', to]] },
    contract: token,
    functionName: 'transfer',
    args: [address(account), address(to), i128(amount)],
  }),
};

/** Has the owner approve an action, without sending it. */
export function prepareOwnerAction(
  network: Network,
  feeKey: Keypair,
  account: string,
  owner: Owner,
  { request, contract = account, functionName, args }: OwnerAction,
): Promise<AuthorizedCall> {
  const described: Request = { ...request, details: [...request.details, ['Account', account]] };
  return AuthorizedCall.create({
    ...network,
    feeKey,
    from: accountSigner(account, async (hash) => ownerProof(await owner.approve(hash, described))),
    contract,
    functionName,
    args,
  });
}

/** Has the owner approve an action, then sends it. */
export async function runOwnerAction(
  ...parameters: Parameters<typeof prepareOwnerAction>
): Promise<Receipt> {
  return (await prepareOwnerAction(...parameters)).submit();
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
  const call = await prepareOwnerAction(network, feeKey, account, owner, {
    request: {
      title: 'Check that the passkey controls the account',
      details: [['Effect', 'None: this approval is tested, not sent']],
    },
    // Harmless even if it were sent: a new account is not paused.
    functionName: 'set_paused',
    args: [xdr.ScVal.scvBool(false)],
  });
  await call.simulate();
}

/** Sends tokens from the fee key to an account. */
export async function fundAccount(
  network: Network,
  from: Keypair,
  account: string,
  token: string,
  amount: bigint,
): Promise<string> {
  const { hash } = await submit(
    network,
    from,
    Operation.invokeContractFunction({
      contract: token,
      function: 'transfer',
      args: [address(from.publicKey()), address(account), i128(amount)],
    }),
  );
  return hash;
}
