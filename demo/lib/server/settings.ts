import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { Stage } from '../../../cli/shared/ledger.ts';
import { testnet } from '../../../cli/src/network.ts';
import { Trouble } from './problem.ts';

/** Every asset contract of Stellar uses 7 decimals. */
export const DECIMALS = 7;
export const UNIT = 10n ** BigInt(DECIMALS);
/** Fixed here, and never read from a request. */
export const AMOUNT = UNIT;
/**
 * Asked by the attacks. An account checks its cap before the token, so a thief
 * needs room under the cap to be refused for his token. The daily cap must not
 * be a whole number: payments of {@link AMOUNT} then always leave this much,
 * by the contract's own count, however many are held or sent at once.
 */
export const ATTACK_AMOUNT = UNIT / 10n;

/** The account of the site, and the only address that it pays. */
export interface Site extends Stage {
  recipient: string;
}

/** The network, the fee key and the addresses, from the environment. */
type Settings = Omit<Site, 'token'>;

/** @throws {Trouble} if a variable is missing or wrong; it is named, never shown */
export function settings(): Settings {
  const { EMPTYENV_ACCOUNT_ID: account = '', DEMO_RECIPIENT: recipient = '', FEE_PAYER_SECRET_KEY: secret = '' } = process.env;
  const wrong = [
    !StrKey.isValidContract(account) && 'EMPTYENV_ACCOUNT_ID',
    !StrKey.isValidEd25519PublicKey(recipient) && 'DEMO_RECIPIENT',
    !StrKey.isValidEd25519SecretSeed(secret) && 'FEE_PAYER_SECRET_KEY',
  ].filter(Boolean);
  if (wrong.length > 0) {
    throw new Trouble('setup', `This site is not set up: ${wrong.join(', ')} is missing or wrong. See docs/demo-site.md.`);
  }
  let network;
  try {
    network = testnet();
  } catch {
    throw new Trouble('setup', 'This site only works on Stellar testnet. Leave STELLAR_NETWORK_PASSPHRASE empty, and STELLAR_RPC_URL empty or an https address.');
  }
  return { network, account, recipient, feeKey: Keypair.fromSecret(secret) };
}
