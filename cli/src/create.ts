/** The `create` command. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Keypair } from '@stellar/stellar-sdk';
import { type AccountConfig, accountAddress, checkAccount, sendAccount, WrongSettingsError } from './deployment.ts';
import { transactionLink } from './explorer.ts';
import { CliError } from './failure.ts';
import { fetchSigningKeys, vercelIssuer } from './issuer.ts';
import { type Network, parseAmount, readDecimals, RejectedError, recipientAddress, StuckServerError, testnet, tokenAddress } from './network.ts';
import { COMMAND, required, type Values } from './options.ts';
import type { Owner } from './owner.ts';
import { checkOwner } from './owner-action.ts';
import { PasskeyOwner, type PasskeyPage } from './passkey.ts';
import { type AccountRecord, feeKey, type Store } from './store.ts';
import { testIssuer, testOwner } from './test-keys.ts';

/** What the options ask for, once checked. */
interface Settings {
  projectId: string;
  /** As typed: the token's decimals are not known yet. */
  cap: string;
  ownerKind: AccountRecord['owner'];
  /** In seconds. */
  keyDelay: bigint;
  recipients: string[];
}

/**
 * Creates an account, then checks that its owner controls it.
 *
 * @returns the account's address
 * @throws {CliError | EmptyenvError} with a message meant for the user
 */
export async function create(values: Values, store: Store, page: PasskeyPage): Promise<string> {
  const { projectId, cap, ownerKind, keyDelay, recipients } = checkOptions(values);
  const network = testnet();
  const token = tokenAddress(values.token, network.networkPassphrase);
  const dailyCap = parseAmount(cap, await readDecimals(network, token));
  const trusted = values.team ? await vercelKeys(values.team) : testIssuer(projectId, store);
  const key = await feeKey(network, store);
  const { owner, record } = await createOwner(ownerKind, projectId, store, page);

  const config = { owner: owner.publicKey, token, dailyCap, recipients, ...trusted, projectId, keyDelay };
  const wasm = values.wasm ? readFileSync(values.wasm) : undefined;
  const { account, hash } = await deploy(network, key, config, wasm, store, record);
  console.log(`Account:     ${account}`);
  console.log(`Deployment:  ${transactionLink(hash)}`);
  let unchecked = 'settings';
  try {
    await checkAccount(network, account, config);
    unchecked = 'owner';
    await checkOwner(network, key, account, owner);
  } catch (error) {
    if (error instanceof WrongSettingsError) throw error;
    throw new CliError(`${messageOf(error)}
Do not send money to ${account} yet: it was created, but its ${unchecked} could not be checked.
${howToContinue(account, recipients, store)}`);
  }
  console.log('Owner:       checked, the account accepts it');
  console.log(`\nSet EMPTYENV_ACCOUNT_ID=${account} in the application, then add money:`);
  console.log(`  ${COMMAND} fund --account ${account} --amount 10`);
  return account;
}

/**
 * Finds the mistakes that can be seen without the network.
 *
 * @throws {CliError} at the first one
 */
function checkOptions(values: Values): Settings {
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
  return { projectId, cap, ownerKind, keyDelay: BigInt(hours) * 3600n, recipients };
}

async function vercelKeys(team: string): Promise<Pick<AccountConfig, 'issuer' | 'keys'>> {
  const issuer = vercelIssuer(team);
  const keys = await fetchSigningKeys(issuer);
  // Vercel answers for any team name, so a typing error is not detected here.
  console.error(`Trusting ${keys.length} keys published by ${issuer}. Check that this is your team: it cannot be changed later.`);
  return { issuer, keys };
}

/**
 * Creates the account. Its address is known and saved before the transaction
 * leaves, so that nothing is lost if the answer never comes.
 *
 * @throws {CliError} that says whether an account exists, or that it is unknown
 */
async function deploy(
  network: Network,
  key: Keypair,
  config: AccountConfig,
  wasm: Uint8Array | undefined,
  store: Store,
  record: AccountRecord,
): Promise<{ account: string; hash: string }> {
  const salt = randomBytes(32);
  const account = accountAddress(network, key.publicKey(), salt);
  let sent = false;
  try {
    return await sendAccount(network, key, config, wasm, salt, () => {
      store.saveAccount(account, record);
      sent = true;
      console.error(`Creating account ${account}, saved to ${store.accountFile(account)}.`);
    });
  } catch (error) {
    if (sent && !(error instanceof RejectedError)) {
      // A server that is behind also answers "MissingValue" for an account that exists.
      const next =
        error instanceof StuckServerError
          ? 'This server is behind, so its answer to the status command proves nothing. Open the link first: only if the transaction is missing there or failed, no account was made.'
          : 'Wait two minutes, then run the status command below. If it fails with "MissingValue", no account was made: run create again.';
      throw new CliError(`${messageOf(error)}
If it was made, the account is ${account}. Do not send money to it yet.
${next}
${howToContinue(account, config.recipients, store)}`);
    }
    store.forgetAccount(account);
    const passkey = record.owner === 'passkey' ? ' The new passkey controls nothing: you can delete it.' : '';
    throw new CliError(`${messageOf(error)}\nNo account was created.${passkey} Run the command again.`);
  }
}

/** What to do with an account whose check did not finish. */
function howToContinue(account: string, recipients: string[], store: Store): string {
  return `Its address and owner are saved in ${store.accountFile(account)}. Running create again would make a second account.
To continue, run these two commands. Send money only if both succeed:
  ${COMMAND} status --account ${account}${recipients.map((recipient) => ` --recipient ${recipient}`).join('')}
    shows the cap, token, project and issuer: compare them with what you asked for.
    It must say "allowed: yes" for each recipient
  ${COMMAND} resume --account ${account}
    changes nothing on a new account, but only succeeds if the owner controls it`;
}

/** The message only: a network error carries its whole request. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error.';
}

/** Makes the owner's key, and what later commands need to find it again. */
async function createOwner(
  kind: AccountRecord['owner'],
  projectId: string,
  store: Store,
  page: PasskeyPage,
): Promise<{ owner: Owner; record: AccountRecord }> {
  if (kind === 'test') return { owner: testOwner(store), record: { owner: kind } };
  const { publicKey, credentialId } = await page.create(`Emptyenv ${projectId}`);
  return { owner: new PasskeyOwner(page, publicKey, credentialId), record: { owner: kind, credentialId } };
}
