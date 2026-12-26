/** The `create` command. */
import { readFileSync } from 'node:fs';
import { type AccountConfig, deployAccount } from './deployment.ts';
import { transactionLink } from './explorer.ts';
import { CliError } from './failure.ts';
import { fetchSigningKeys, vercelIssuer } from './issuer.ts';
import { parseAmount, readDecimals, recipientAddress, testnet, tokenAddress } from './network.ts';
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

  const { account, hash } = await deployAccount(
    network,
    key,
    { owner: owner.publicKey, token, dailyCap, recipients, ...trusted, projectId, keyDelay },
    values.wasm ? readFileSync(values.wasm) : undefined,
  );
  store.saveAccount(account, record);
  console.log(`Account:     ${account}`);
  console.log(`Deployment:  ${transactionLink(hash)}`);
  try {
    await checkOwner(network, key, account, owner);
  } catch (error) {
    console.error(`Do not send money to ${account}: its owner could not be checked.`);
    throw error;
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
