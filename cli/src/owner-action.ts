/** What the owner can do: the calls, their words, and their approval. */
import { createHash } from 'node:crypto';
import { type Keypair, scValToNative, type xdr } from '@stellar/stellar-sdk';
import {
  accountSigner,
  AuthorizedCall,
  type AuthorizedCallDetails,
  EmptyenvError,
  type Receipt,
} from 'emptyenv';
import { CliError } from './failure.ts';
import type { SigningKey } from './issuer.ts';
import { formatAmount, type Network, RejectedError } from './network.ts';
import { type Owner, ownerProof, type Request } from './owner.ts';
import { address, bool, i128, signingKey, text } from './scval.ts';

/** An action of the owner: only a call. The words come from {@link describeCall}. */
export interface OwnerAction {
  /** The called contract; the account itself by default. */
  contract?: string;
  functionName: string;
  args: xdr.ScVal[];
}

/** Every action of the owner this command knows. */
export const ownerActions = {
  setPaused: (paused: boolean): OwnerAction => ({ functionName: 'set_paused', args: [bool(paused)] }),
  setDailyCap: (cap: bigint): OwnerAction => ({ functionName: 'set_daily_cap', args: [i128(cap)] }),
  setRecipient: (recipient: string, allowed: boolean): OwnerAction => ({
    functionName: 'set_recipient',
    args: [address(recipient), bool(allowed)],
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

/** An action, who approves it and who pays its fees. */
export interface OwnerRequest {
  network: Network;
  feeKey: Keypair;
  account: string;
  owner: Owner;
  action: OwnerAction;
  /** Of the account's token, to show amounts to the owner. */
  decimals: number;
  /** Shown with the call, for what the call itself does not say. */
  note?: string;
}

/** Has the owner approve an action, without sending it. */
export function prepareOwnerAction({
  network,
  feeKey,
  account,
  owner,
  action: { contract = account, functionName, args },
  decimals,
  note,
}: OwnerRequest): Promise<AuthorizedCall> {
  const from = accountSigner(account, async (hash, call) => {
    const { title, details } = describeCall(call, decimals);
    return ownerProof(await owner.approve(hash, { title, details: note ? [...details, ['Note', note]] : details }));
  });
  return AuthorizedCall.create({ ...network, feeKey, from, contract, functionName, args });
}

/**
 * Has the owner approve an action, then sends it. If the result is unclear, it
 * waits until the approval is used or dead.
 *
 * @param record - receives the approved call before it is sent, and again with
 *   its transactions before the wait
 * @throws {RejectedError | EmptyenvError} the latter is `uncertain` if the
 *   action may still have been done
 */
export async function runOwnerAction(
  request: OwnerRequest,
  record: (call: AuthorizedCall) => void = () => {},
): Promise<Receipt> {
  const call = await prepareOwnerAction(request);
  record(call);
  try {
    return await call.submit();
  } catch (error) {
    if (!(error instanceof EmptyenvError) || !(error.kind === 'uncertain' || error.hash)) throw error;
    record(call);
    console.error(`${error.message}\nWaiting until this approval is used or expires, about five minutes at most.`);
    const receipt = await call.settle();
    if (receipt) return receipt;
    throw error.kind === 'uncertain'
      ? new RejectedError('The approval expired unused: this action was not done. Run the command again.')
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
  const call = await prepareOwnerAction({
    network,
    feeKey,
    account,
    owner,
    // Harmless even if it were sent: a new account is not paused.
    action: ownerActions.setPaused(false),
    decimals: 0,
    note: 'Checks that the passkey controls the account. It is tested, not sent.',
  });
  await call.simulate();
}
