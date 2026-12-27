import { readFileSync } from 'node:fs';
import type { Keypair } from '@stellar/stellar-sdk';
import type { TestIssuer } from 'emptyenv/testing';
import { type AccountConfig, deployAccount } from '../src/deployment.ts';
import { readKeySet } from '../src/issuer.ts';
import type { Network } from '../src/network.ts';
import { isCodeInstalled } from './ledger.ts';
import { patiently } from './patiently.ts';

const WASM = new URL('../../contracts/emptyenv_account.wasm', import.meta.url);

/**
 * Creates an account that trusts a test issuer instead of Vercel, for the demo
 * and the local site. Each attempt is a new account, so nothing is saved.
 *
 * @returns its address, and the transaction that created it
 * @throws {NoAnswer} if testnet stays silent
 */
export async function deployTestAccount(
  network: Network,
  feeKey: Keypair,
  issuer: TestIssuer,
  rules: Omit<AccountConfig, 'issuer' | 'keys' | 'keyDelay'>,
  say: (line: string) => void,
): Promise<{ account: string; hash: string }> {
  const installed = await patiently('look for the contract code', () => isCodeInstalled(network), say);
  const config = { ...rules, issuer: issuer.issuer, keys: readKeySet(issuer.keySet()), keyDelay: 86_400n };
  return patiently(
    'deploy the account',
    // Testnet is reset now and then, which removes the installed code.
    () => deployAccount(network, feeKey, config, installed ? undefined : readFileSync(WASM)),
    say,
  );
}
