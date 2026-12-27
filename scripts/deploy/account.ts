import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { toHex } from 'emptyenv';
import { isCodeInstalled } from '../../cli/shared/ledger.ts';
import { patiently } from '../../cli/shared/patiently.ts';
import { buyUsdc, USDC } from '../../cli/shared/usdc.ts';
import { accountExists } from '../../cli/src/account.ts';
import { type AccountConfig, accountAddress, checkAccount, deployAccount } from '../../cli/src/deployment.ts';
import { contractLink } from '../../cli/src/explorer.ts';
import { CliError } from '../../cli/src/failure.ts';
import { fetchSigningKeys, vercelIssuer } from '../../cli/src/issuer.ts';
import { ensureFunded, formatAmount, type Network, readBalance } from '../../cli/src/network.ts';
import type { Owner } from '../../cli/src/owner.ts';
import { checkOwner } from '../../cli/src/owner-action.ts';
import { Store } from '../../cli/src/store.ts';
import { fundAccount } from '../../cli/src/transfer.ts';
import type { Progress } from './progress.ts';

const UNIT = 10_000_000n;
/** Not whole numbers: see "The daily cap" in `docs/demo-site.md`. */
export const DAILY_CAP = 200n * UNIT + UNIT / 2n;
export const FUNDS = 601n * UNIT + UNIT / 2n;

/** Where the owner creates and uses the passkey. */
export interface Passkeys {
  create(name: string): Promise<{ publicKey: Uint8Array; credentialId: string }>;
  owner(publicKey: Uint8Array, credentialId: string): Owner;
  close(message: string): Promise<void>;
}

export interface AccountTools {
  network: Network;
  fetch: typeof fetch;
  passkeys: Passkeys;
  say: (line: string) => void;
  /** Root of the repository. */
  root: string;
}

/**
 * Creates and funds the account of the live site, or continues where an
 * earlier run stopped. Every key and the account's address are fixed on disk
 * before they are used, so a repeated run never makes a second account.
 *
 * @param testXlm - pays test XLM instead of USDC
 */
export async function prepareAccount(
  { network, fetch, passkeys, say, root }: AccountTools,
  progress: Progress,
  project: string,
  testXlm: boolean,
): Promise<{ account: string; recipient: string; feeKey: Keypair }> {
  const { steps } = progress;
  const patient = <T>(what: string, work: () => Promise<T>) => patiently(what, work, say);

  if (!steps.feeKey || !steps.wallet) {
    progress.save({ feeKey: Keypair.random().secret(), wallet: Keypair.random().secret() });
  }
  const feeKey = Keypair.fromSecret(steps.feeKey!);
  const wallet = Keypair.fromSecret(steps.wallet!);
  const result = { recipient: wallet.publicKey(), feeKey };
  if (steps.account && steps.funded) {
    say(`Account already created and funded: ${steps.account}`);
    return { ...result, account: steps.account };
  }

  await patient('fund the fee key and the visitor wallet with friendbot', async () => {
    for (const key of [feeKey, wallet]) await ensureFunded(network, key.publicKey());
  });
  if (!steps.token) {
    if (testXlm) progress.save({ token: 'XLM' });
    else {
      const bought = await patient(
        'buy test USDC',
        buyUsdc(network, feeKey, wallet, FUNDS, steps.purchase, (purchase) => progress.save({ purchase })),
      );
      if (!bought) {
        progress.save({ purchase: undefined });
        throw new CliError(
          `Nobody sells ${formatAmount(FUNDS, 7)} test USDC on testnet's exchange now. Run the command again later, or accept test XLM instead: npm run deploy -- --test-xlm`,
        );
      }
      progress.save({ token: 'USDC', purchase: undefined });
      say(`Bought ${formatAmount(FUNDS, 7)} of Circle's test USDC with test XLM.`);
    }
  }
  const token = (steps.token === 'XLM' ? Asset.native() : USDC).contractId(network.networkPassphrase);

  if (!steps.owner) {
    say('Your turn: create the owner passkey in the browser page that opens.');
    const { publicKey, credentialId } = await passkeys.create('Emptyenv live demo');
    progress.save({ owner: { publicKey: toHex(publicKey), credentialId } });
  }
  const { publicKey, credentialId } = steps.owner!;
  const issuer = vercelIssuer(steps.team!);
  if (!steps.creation) {
    const keys = await fetchSigningKeys(issuer, fetch);
    progress.save({
      creation: {
        salt: randomBytes(32).toString('hex'),
        keys: keys.map(({ kid, modulus }) => ({ kid, modulus: toHex(modulus) })),
      },
    });
  }
  const { salt, keys } = steps.creation!;
  const config: AccountConfig = {
    owner: Buffer.from(publicKey, 'hex'),
    token,
    dailyCap: DAILY_CAP,
    recipients: [wallet.publicKey()],
    issuer,
    projectId: project,
    keys: keys.map(({ kid, modulus }) => ({ kid, modulus: Buffer.from(modulus, 'hex') })),
    keyDelay: 86_400n,
  };
  if (!steps.account) {
    const expected = accountAddress(network, feeKey.publicKey(), Buffer.from(salt, 'hex'));
    await patient('create the account', async () => {
      // Also true if an earlier attempt succeeded without an answer.
      if (await accountExists(network, expected)) return checkAccount(network, expected, config);
      const wasm = (await isCodeInstalled(network)) ? undefined : readFileSync(join(root, 'contracts/emptyenv_account.wasm'));
      await deployAccount(network, feeKey, config, wasm, Buffer.from(salt, 'hex'));
    });
    // For the owner's commands, such as set-cap and withdraw.
    new Store(join(root, '.emptyenv')).saveAccount(expected, { owner: 'passkey', credentialId });
    progress.save({ account: expected });
  }
  const account = steps.account!;
  say(`Account: ${contractLink(account)}`);

  if (!steps.ownerChecked) {
    say('Your turn: approve once with the passkey. It proves that the passkey controls the account, before any money goes in.');
    await checkOwner(network, feeKey, account, passkeys.owner(Buffer.from(publicKey, 'hex'), credentialId));
    progress.save({ ownerChecked: true });
  }
  const store = new Store(join(progress.folder, 'transfer'));
  await patient('put money in the account', async () => {
    // Money that is there came from an earlier attempt. A transfer without a
    // known result is still followed by fundAccount.
    const balance = await readBalance(network, token, account);
    if (balance < FUNDS) await fundAccount(network, store, feeKey, account, token, FUNDS);
  });
  progress.save({ funded: true });
  say(`The account holds ${formatAmount(FUNDS, 7)} test ${steps.token} and pays at most ${formatAmount(DAILY_CAP, 7)} a day.`);
  return { ...result, account };
}
