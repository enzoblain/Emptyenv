/** The commands on an account that exists. */
import { StrKey } from '@stellar/stellar-sdk';
import type { Receipt } from 'emptyenv';
import { isRecipient, readIdentity, readKey, readRules, type Rules } from './account.ts';
import { transactionLink } from './explorer.ts';
import { CliError } from './failure.ts';
import { fetchSigningKeys } from './issuer.ts';
import { formatAmount, type Network, parseAmount, readBalance, readDecimals, recipientAddress, testnet } from './network.ts';
import { COMMAND, required, type Values } from './options.ts';
import type { Owner } from './owner.ts';
import { type OwnerAction, ownerActions, runOwnerAction } from './owner-action.ts';
import { PasskeyOwner, type PasskeyPage } from './passkey.ts';
import { feeKey, type Store } from './store.ts';
import { testOwner } from './test-keys.ts';
import { fundAccount, withdraw } from './transfer.ts';

/** The account a command works on, and what it works with. */
interface Context {
  network: Network;
  account: string;
  rules: Rules;
  /** Of the account's token. */
  decimals: number;
  values: Values;
  store: Store;
  page: PasskeyPage;
}

type Command = (context: Context) => Promise<void>;

const COMMANDS = new Map<string, Command>([
  ['status', statusCommand],
  ['fund', fundCommand],
  ['pause', byOwner(() => [ownerActions.setPaused(true)])],
  ['resume', byOwner(() => [ownerActions.setPaused(false)])],
  ['set-cap', byOwner((context) => [ownerActions.setDailyCap(amountOf(context, 'cap'))])],
  ['allow', byOwner(({ values }) => recipientChanges(values, true))],
  ['disallow', byOwner(({ values }) => recipientChanges(values, false))],
  ['add-keys', byOwner(missingKeys)],
  ['remove-key', byOwner(({ values }) => [ownerActions.removeKey(required(values, 'kid'))])],
  ['withdraw', withdrawCommand],
]);

/**
 * Runs a command on the account that the options or the environment name.
 *
 * @returns the account's address
 * @throws {CliError | EmptyenvError} with a message meant for the user
 */
export async function manage(name: string, values: Values, store: Store, page: PasskeyPage): Promise<string> {
  const command = COMMANDS.get(name);
  if (!command) throw new CliError(`Unknown command "${name}". Run ${COMMAND} --help for the list.`);
  const account = values.account ?? process.env.EMPTYENV_ACCOUNT_ID ?? '';
  if (!StrKey.isValidContract(account)) {
    throw new CliError('Add --account <C...>, or set EMPTYENV_ACCOUNT_ID to the address of the account.');
  }
  const network = testnet();
  const rules = await readRules(network, account);
  const decimals = await readDecimals(network, rules.token);
  await command({ network, account, rules, decimals, values, store, page });
  return account;
}

/** Checks the addresses before it shows anything. The contract cannot list whom it allows: it only answers for one. */
async function statusCommand({ network, account, rules, decimals, values }: Context): Promise<void> {
  const recipients = (values.recipient ?? []).map(recipientAddress);
  const [issuer, project] = await readIdentity(network, account);
  const balance = await readBalance(network, rules.token, account);
  console.log(`Account:     ${account}
Balance:     ${formatAmount(balance, decimals)}
Token:       ${rules.token}
Payments:    ${rules.paused ? 'paused' : 'allowed'}
Daily cap:   ${formatAmount(rules.daily_cap, decimals)}, ${formatAmount(rules.spent_today, decimals)} paid today (UTC)
Project:     ${project}
Issuer:      ${issuer}`);
  for (const recipient of recipients) {
    console.log(`Recipient:   ${recipient}, allowed: ${(await isRecipient(network, account, recipient)) ? 'yes' : 'no'}`);
  }
  if (values.kid) console.log(`Issuer key:  ${values.kid}, trusted: ${await trust(network, account, values.kid)}`);
}

/** Whether tokens signed by this key are accepted: a new key has to wait. */
async function trust(network: Network, account: string, kid: string): Promise<string> {
  const key = await readKey(network, account, kid);
  if (!key) return 'no';
  const start = Number(key.active_at) * 1000;
  return start <= Date.now() ? 'yes' : `not before ${new Date(start).toISOString()}`;
}

async function fundCommand(context: Context): Promise<void> {
  const { network, store, account, rules } = context;
  const key = await feeKey(network, store);
  const receipt = await fundAccount(network, store, key, account, rules.token, amountOf(context, 'amount'));
  console.log(`Funded:      ${evidence(receipt)}`);
}

/** Checks the amount and the recipient before any key is made or used. */
async function withdrawCommand(context: Context): Promise<void> {
  const { network, store, account, rules, decimals, values } = context;
  const amount = amountOf(context, 'amount');
  if (amount === 0n) throw new CliError('The amount must be greater than zero.');
  const to = recipientAddress(required(values, 'to'));
  const key = await feeKey(network, store);
  const owner = findOwner(context);
  const receipt = await withdraw(network, store, key, { account, owner, token: rules.token, to, amount, decimals });
  console.log(`transfer: ${evidence(receipt)}`);
}

/** A command that has the owner approve each action of a list, in order. */
function byOwner(listActions: (context: Context) => OwnerAction[] | Promise<OwnerAction[]>): Command {
  return async (context) => {
    const { network, store, account, decimals } = context;
    const actions = await listActions(context);
    const key = await feeKey(network, store);
    if (actions.length === 0) return;
    const owner = findOwner(context);
    for (const action of actions) {
      const receipt = await runOwnerAction({ network, feeKey: key, account, owner, action, decimals });
      console.log(`${action.functionName}: ${evidence(receipt)}`);
    }
  };
}

function recipientChanges({ recipient = [] }: Values, allowed: boolean): OwnerAction[] {
  const recipients = recipient.map(recipientAddress);
  if (recipients.length === 0) throw new CliError('Add --recipient <address>.');
  return recipients.map((address) => ownerActions.setRecipient(address, allowed));
}

/** Adds the keys that Vercel published since the account was created. */
async function missingKeys({ network, account }: Context): Promise<OwnerAction[]> {
  const [issuer] = await readIdentity(network, account);
  if (!issuer.startsWith('https://oidc.vercel.com/')) {
    throw new CliError('This account trusts a test issuer, which publishes no keys.');
  }
  const actions: OwnerAction[] = [];
  for (const key of await fetchSigningKeys(issuer)) {
    if ((await readKey(network, account, key.kid)) === null) actions.push(ownerActions.addKey(key));
  }
  if (actions.length === 0) console.log('The account already knows every published key; a new one waits for its delay.');
  return actions;
}

/** @throws {CliError} if the test key at hand is not the account's owner */
function findOwner({ store, page, account, rules, values }: Context): Owner {
  const record = store.account(account);
  const owner =
    (values.owner ?? record?.owner) === 'test'
      ? testOwner(store)
      : new PasskeyOwner(page, rules.owner, record?.credentialId);
  if (!Buffer.from(owner.publicKey).equals(rules.owner)) {
    throw new CliError("EMPTYENV_TEST_OWNER_KEY is not this account's owner.");
  }
  return owner;
}

/** Reads an option as an amount of the account's token. */
function amountOf({ values, decimals }: Context, name: 'amount' | 'cap'): bigint {
  return parseAmount(required(values, name), decimals);
}

/** Where to see a transaction. One sent by someone else has no known hash. */
function evidence({ hash }: Receipt): string {
  return hash ? transactionLink(hash) : 'done';
}
