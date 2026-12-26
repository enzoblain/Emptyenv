/** Creates an account, and checks that it is the one that was asked for. */
import { randomBytes } from 'node:crypto';
import { Address, hash as sha256, type Keypair, Operation, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { isRecipient, readIdentity, readKey, readRules } from './account.ts';
import { CliError } from './failure.ts';
import type { SigningKey } from './issuer.ts';
import { type Network, type Pending, submit } from './network.ts';
import { address, bytes, i128, signingKey, struct, text, u64, vec } from './scval.ts';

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

/** Encodes the arguments of `__constructor`, in its order. */
export function constructorArgs(config: AccountConfig): xdr.ScVal[] {
  return [
    bytes(config.owner),
    address(config.token),
    i128(config.dailyCap),
    vec(config.recipients.map(address)),
    struct({
      issuer: text(config.issuer),
      key_delay: u64(config.keyDelay),
      keys: vec(config.keys.map(signingKey)),
      project_id: text(config.projectId),
    }),
  ];
}

/** The account exists, but is not the one that was asked for. */
export class WrongSettingsError extends CliError {}

/**
 * Deploys an account, then reads it back.
 *
 * @param deployer - pays for the deployment and keeps no right over the account
 * @param wasm - contract code to upload; the code already on testnet by default
 * @param salt - gives the address, see {@link accountAddress}; random by default
 * @throws {CliError} if the deployment fails or the account differs from `config`
 */
export async function deployAccount(
  network: Network,
  deployer: Keypair,
  config: AccountConfig,
  wasm?: Uint8Array,
  salt: Uint8Array = randomBytes(32),
): Promise<{ account: string; hash: string }> {
  const created = await sendAccount(network, deployer, config, wasm, salt);
  await checkAccount(network, created.account, config);
  return created;
}

/**
 * The first half of {@link deployAccount}, for a caller that must know what
 * exists even if the check then fails: {@link checkAccount} is left to it.
 *
 * @param onSend - called before the transaction that creates the account leaves
 * @throws {CliError} if the deployment fails, or if its result is unknown
 */
export async function sendAccount(
  network: Network,
  deployer: Keypair,
  config: AccountConfig,
  wasm: Uint8Array | undefined,
  salt: Uint8Array,
  onSend?: (pending: Pending) => void,
): Promise<{ account: string; hash: string }> {
  const code = wasm
    ? (await submit(network, deployer, Operation.uploadContractWasm({ wasm }))).value
    : bytes(Buffer.from(CONTRACT_CODE, 'hex'));
  const { value, hash } = await submit(
    network,
    deployer,
    Operation.createCustomContract({
      address: new Address(deployer.publicKey()),
      wasmHash: scValToNative(code!) as Uint8Array,
      salt,
      constructorArgs: constructorArgs(config),
    }),
    { ...(onSend && { onSend }) },
  );
  return { account: String(scValToNative(value!)), hash };
}

/**
 * Address of the account that a deployer makes with a salt, known before it
 * exists: a second attempt with the same salt can only find the first account.
 */
export function accountAddress({ networkPassphrase }: Network, deployer: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(Buffer.from(networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(sha256(preimage.toXdr()));
}

/**
 * Compares an account on the ledger with the settings it should have.
 *
 * @throws {WrongSettingsError} if one differs
 * @throws {CliError} if one cannot be read
 */
export async function checkAccount(network: Network, account: string, config: AccountConfig): Promise<void> {
  const rules = await readRules(network, account);
  const identity = await readIdentity(network, account);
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
    const key = await readKey(network, account, kid);
    checks.push(key !== null && same(key.modulus, modulus));
  }
  if (checks.includes(false)) {
    throw new WrongSettingsError(`Account ${account} does not have the requested settings. Do not send money to it.`);
  }
}
