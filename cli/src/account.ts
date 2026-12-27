/** Reads an account as it is on the ledger. */
import { Contract } from '@stellar/stellar-sdk';
import { type Network, read } from './network.ts';
import { address, text } from './scval.ts';

/** Current rules, as the contract returns them. */
export interface Rules {
  daily_cap: bigint;
  owner: Uint8Array;
  paused: boolean;
  spent_today: bigint;
  token: string;
}

/** An issuer key, as the contract returns it. */
export interface TrustedKey {
  /** Unix time from which its tokens are accepted. */
  active_at: bigint;
  modulus: Uint8Array;
}

/** Whether a contract exists at this address. */
export async function accountExists({ server }: Network, account: string): Promise<boolean> {
  const { entries } = await server.getLedgerEntries(new Contract(account).getFootprint());
  return entries.length > 0;
}

/** @throws {CliError} if there is no account at this address */
export async function readRules(network: Network, account: string): Promise<Rules> {
  return (await read(network, account, 'rules')) as Rules;
}

/** Whose tokens the account accepts. It never changes. */
export async function readIdentity(network: Network, account: string): Promise<[issuer: string, project: string]> {
  return (await read(network, account, 'identity')) as [string, string];
}

/** Whether the server can pay this address. */
export async function isRecipient(network: Network, account: string, recipient: string): Promise<boolean> {
  return (await read(network, account, 'is_recipient', [address(recipient)])) as boolean;
}

/** Returns the issuer key, or null if `kid` is not registered. */
export async function readKey(
  network: Network,
  account: string,
  kid: string,
): Promise<TrustedKey | null> {
  return ((await read(network, account, 'signing_key', [text(kid)])) as TrustedKey | undefined) ?? null;
}
