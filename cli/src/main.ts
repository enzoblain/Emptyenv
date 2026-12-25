#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Address, StrKey } from '@stellar/stellar-sdk';
import { EmptyenvError } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import {
  checkOwner,
  deployAccount,
  fundAccount,
  type OwnerAction,
  ownerActions,
  readIdentity,
  readKey,
  readRules,
  runOwnerAction,
} from './account.ts';
import { CliError } from './failure.ts';
import { fetchSigningKeys, readKeySet, vercelIssuer } from './issuer.ts';
import { formatAmount, parseAmount, read, recipientAddress, testnet, tokenAddress } from './network.ts';
import { type Owner, TestOwner } from './owner.ts';
import { PasskeyOwner, PasskeyPage } from './passkey.ts';
import { feeKey, Store } from './store.ts';

const HELP = `Creates and manages Emptyenv accounts. Testnet only.

  emptyenv create --project <prj_...> --team <slug> --cap <amount> --recipient <address>
  emptyenv <command> [--account <C...>]

Create
  --project <id>        Vercel project ID (Settings, General)
  --team <slug>         Vercel team slug; its published keys are downloaded
  --environment <name>  only "production", the default: the contract refuses the others
  --cap <amount>        most the server can pay per UTC day, for example 5
  --recipient <address> who the server can pay; repeat it for several
  --token <token>       native (default, test XLM), CODE:ISSUER or a contract address
  --key-delay <hours>   wait before a new issuer key is trusted, 1 to 720 (default 24)
  --owner <kind>        passkey (default) or test, a software key for automated runs only
  --test-issuer         trust a local test issuer instead of Vercel
  --wasm <file>         upload this contract instead of using the code on testnet

Commands on an account (default: EMPTYENV_ACCOUNT_ID)
  status                              show the rules
  fund --amount <amount>              send tokens from the fee key
  pause | resume                      owner: stop or restart server payments
  set-cap --cap <amount>              owner: change the daily cap
  allow | disallow --recipient <a>    owner: change who the server can pay
  add-keys                            owner: trust the keys Vercel published since
  remove-key --kid <id>               owner: stop trusting an issuer key
  withdraw --to <a> --amount <amount> owner: take money out

Keys are read from the environment, never from options. Missing testnet keys are
generated in .emptyenv/, which git ignores. The fee key pays network fees and has
no right over an account's money.
`;

const options = {
  account: { type: 'string' },
  amount: { type: 'string' },
  cap: { type: 'string' },
  environment: { type: 'string', default: 'production' },
  help: { type: 'boolean', short: 'h' },
  'key-delay': { type: 'string', default: '24' },
  kid: { type: 'string' },
  owner: { type: 'string' },
  project: { type: 'string' },
  recipient: { type: 'string', multiple: true },
  team: { type: 'string' },
  'test-issuer': { type: 'boolean' },
  to: { type: 'string' },
  token: { type: 'string', default: 'native' },
  wasm: { type: 'string' },
} as const;

type Values = ReturnType<typeof parse>['values'];

function parse(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch (error) {
    throw new CliError(`${(error as Error).message}\nRun emptyenv --help for the options.`);
  }
}

function required(values: Values, name: 'amount' | 'cap' | 'kid' | 'project' | 'to'): string {
  const value = values[name];
  if (!value) throw new CliError(`Add --${name}. Run emptyenv --help for the options.`);
  return value;
}

/**
 * Runs one command.
 *
 * @param args - command line, without the program
 * @param store - where generated keys and account records are kept
 * @param page - where the owner uses a passkey
 * @returns the account's address, or undefined after `--help`
 * @throws {CliError | EmptyenvError} with a message meant for the user
 */
export async function run(
  args: string[],
  store = new Store(),
  page = new PasskeyPage(),
): Promise<string | undefined> {
  const { values, positionals } = parse(args);
  const [command, ...extra] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return undefined;
  }
  if (extra.length > 0) throw new CliError(`Unexpected "${extra[0]}". Run emptyenv --help for the options.`);
  store.load();
  let outcome = 'The command failed';
  try {
    const account = await (command === 'create' ? create(values, store, page) : manage(command, values, store, page));
    outcome = 'Done';
    return account;
  } finally {
    await page.close(outcome);
  }
}

async function create(values: Values, store: Store, page: PasskeyPage): Promise<string> {
  const projectId = required(values, 'project');
  const cap = required(values, 'cap');
  if (values.environment !== 'production') {
    throw new CliError('The contract only accepts production deployments. Remove --environment.');
  }
  if (Boolean(values.team) === Boolean(values['test-issuer'])) {
    throw new CliError('Choose who signs the tokens: --team <slug> for Vercel, or --test-issuer for local tests.');
  }
  const ownerKind = values.owner ?? 'passkey';
  if (ownerKind !== 'passkey' && ownerKind !== 'test') {
    throw new CliError('--owner is passkey or test.');
  }
  const hours = Number(values['key-delay']);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
    throw new CliError('--key-delay is a whole number of hours from 1 to 720.');
  }
  const recipients = [...new Set((values.recipient ?? []).map(recipientAddress))];
  if (recipients.length === 0) throw new CliError('Add at least one --recipient: the server can pay nobody else.');

  const network = testnet();
  const token = tokenAddress(values.token, network.networkPassphrase);
  const decimals = await readDecimals(network, token);
  const dailyCap = parseAmount(cap, decimals);
  const { issuer, keys } = values.team
    ? await vercelKeys(vercelIssuer(values.team))
    : testKeys(projectId, store);
  const key = await feeKey(network, store);

  let owner: Owner;
  let credentialId: string | undefined;
  if (ownerKind === 'test') {
    owner = testOwner(store);
  } else {
    const passkey = await page.create(`Emptyenv ${projectId}`);
    credentialId = passkey.credentialId;
    owner = new PasskeyOwner(page, passkey.publicKey, credentialId);
  }

  const { account, hash } = await deployAccount(
    network,
    key,
    { owner: owner.publicKey, token, dailyCap, recipients, issuer, projectId, keys, keyDelay: BigInt(hours) * 3600n },
    values.wasm ? readFileSync(values.wasm) : undefined,
  );
  store.saveAccount(account, { owner: ownerKind, ...(credentialId && { credentialId }) });
  console.log(`Account:     ${account}`);
  console.log(`Deployment:  ${explorer(hash)}`);
  try {
    await checkOwner(network, key, account, owner);
  } catch (error) {
    console.error(`Do not send money to ${account}: its owner could not be checked.`);
    throw error;
  }
  console.log('Owner:       checked, the account accepts it');
  console.log(`\nSet EMPTYENV_ACCOUNT_ID=${account} in the application, then add money:`);
  console.log(`  emptyenv fund --account ${account} --amount 10`);
  return account;
}

async function manage(command: string, values: Values, store: Store, page: PasskeyPage): Promise<string> {
  const known = ['status', 'fund', 'pause', 'resume', 'set-cap', 'allow', 'disallow', 'add-keys', 'remove-key', 'withdraw'];
  if (!known.includes(command)) {
    throw new CliError(`Unknown command "${command}". Run emptyenv --help for the list.`);
  }
  const account = values.account ?? process.env.EMPTYENV_ACCOUNT_ID ?? '';
  if (!StrKey.isValidContract(account)) {
    throw new CliError('Add --account <C...>, or set EMPTYENV_ACCOUNT_ID to the address of the account.');
  }
  const network = testnet();
  const rules = await readRules(network, account);
  const decimals = await readDecimals(network, rules.token);
  const amount = (name: 'amount' | 'cap') => {
    const value = parseAmount(required(values, name), decimals);
    return { value, shown: formatAmount(value, decimals) };
  };

  if (command === 'status') {
    const [issuer, project] = await readIdentity(network, account);
    const balance = (await read(network, rules.token, 'balance', [new Address(account).toScVal()])) as bigint;
    console.log(`Account:     ${account}
Balance:     ${formatAmount(balance, decimals)}
Token:       ${rules.token}
Payments:    ${rules.paused ? 'paused' : 'allowed'}
Daily cap:   ${formatAmount(rules.daily_cap, decimals)}, ${formatAmount(rules.spent_today, decimals)} paid today (UTC)
Project:     ${project}
Issuer:      ${issuer}`);
    return account;
  }

  const actions: OwnerAction[] = [];
  switch (command) {
    case 'pause':
    case 'resume':
      actions.push(ownerActions.setPaused(command === 'pause'));
      break;
    case 'set-cap': {
      const cap = amount('cap');
      actions.push(ownerActions.setDailyCap(cap.value, cap.shown));
      break;
    }
    case 'allow':
    case 'disallow': {
      const recipients = (values.recipient ?? []).map(recipientAddress);
      if (recipients.length === 0) throw new CliError('Add --recipient <address>.');
      actions.push(...recipients.map((recipient) => ownerActions.setRecipient(recipient, command === 'allow')));
      break;
    }
    case 'add-keys': {
      const [issuer] = await readIdentity(network, account);
      if (!issuer.startsWith('https://oidc.vercel.com/')) {
        throw new CliError('This account trusts a test issuer, which publishes no keys.');
      }
      for (const key of await fetchSigningKeys(issuer)) {
        if ((await readKey(network, account, key.kid)) === null) actions.push(ownerActions.addKey(key, issuer));
      }
      if (actions.length === 0) console.log('The account already trusts every published key.');
      break;
    }
    case 'remove-key':
      actions.push(ownerActions.removeKey(required(values, 'kid')));
      break;
    case 'withdraw': {
      const { value, shown } = amount('amount');
      if (value === 0n) throw new CliError('The amount must be greater than zero.');
      actions.push(ownerActions.withdraw(account, rules.token, recipientAddress(required(values, 'to')), value, shown));
      break;
    }
  }

  const key = await feeKey(network, store);
  if (command === 'fund') {
    const { value } = amount('amount');
    console.log(`Funded:      ${explorer(await fundAccount(network, key, account, rules.token, value))}`);
    return account;
  }
  if (actions.length === 0) return account;
  const record = store.account(account);
  const owner =
    (values.owner ?? record?.owner) === 'test'
      ? testOwner(store)
      : new PasskeyOwner(page, rules.owner, record?.credentialId);
  if (!Buffer.from(owner.publicKey).equals(rules.owner)) {
    throw new CliError("EMPTYENV_TEST_OWNER_KEY is not this account's owner.");
  }
  for (const action of actions) {
    const { hash } = await runOwnerAction(network, key, account, owner, action);
    console.log(`${action.request.title}: ${hash ? explorer(hash) : 'done'}`);
  }
  return account;
}

async function readDecimals(network: ReturnType<typeof testnet>, token: string): Promise<number> {
  return Number(await read(network, token, 'decimals'));
}

async function vercelKeys(issuer: string) {
  const keys = await fetchSigningKeys(issuer);
  // Vercel answers for any team name, so a typing error is not detected here.
  console.error(`Trusting ${keys.length} keys published by ${issuer}. Check that this is your team: it cannot be changed later.`);
  return { issuer, keys };
}

function testKeys(projectId: string, store: Store) {
  const saved = process.env.EMPTYENV_TEST_ISSUER_KEY;
  const issuer = createTestIssuer({ projectId, ...(saved && { key: saved }) });
  if (!saved) store.addSecret('EMPTYENV_TEST_ISSUER_KEY', issuer.exportKey());
  return { issuer: issuer.issuer, keys: readKeySet(issuer.keySet()) };
}

function testOwner(store: Store): TestOwner {
  const saved = process.env.EMPTYENV_TEST_OWNER_KEY;
  const owner = new TestOwner(saved);
  if (!saved) store.addSecret('EMPTYENV_TEST_OWNER_KEY', owner.exportKey());
  return owner;
}

function explorer(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

if (import.meta.main) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    const expected = error instanceof CliError || error instanceof EmptyenvError;
    // The message only: network errors carry their whole request.
    const message = error instanceof Error ? error.message : 'unknown';
    console.error(expected ? message : `Unexpected error: ${message}`);
    process.exitCode = 1;
  }
}
