import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { CliError } from './failure.ts';
import type { Network } from './network.ts';

/** Environment variables that hold a secret. All are for testnet only. */
const SECRETS = ['FEE_PAYER_SECRET_KEY', 'EMPTYENV_TEST_OWNER_KEY', 'EMPTYENV_TEST_ISSUER_KEY'] as const;
export type SecretName = (typeof SECRETS)[number];

/** What later commands need to know about an account. Nothing here is secret. */
export interface AccountRecord {
  owner: 'passkey' | 'test';
  /** Which passkey to ask for. */
  credentialId?: string;
}

/**
 * Folder where the command keeps generated testnet keys and account records.
 * It ignores itself, so it is never committed, whatever the project's rules.
 */
export class Store {
  readonly #folder: string;

  constructor(folder = '.emptyenv') {
    this.#folder = folder;
  }

  get secretsFile(): string {
    return join(this.#folder, 'secrets.env');
  }

  /** Reads generated keys into the environment. Variables already set win. */
  load(): void {
    // A variable left empty in a copied .env.example would hide the saved key.
    for (const name of SECRETS) if (process.env[name] === '') delete process.env[name];
    if (existsSync(this.secretsFile)) process.loadEnvFile(this.secretsFile);
  }

  /** Keeps a generated key for later commands, in this process too. */
  addSecret(name: SecretName, value: string): void {
    this.#prepare();
    const current = existsSync(this.secretsFile) ? readFileSync(this.secretsFile, 'utf8') : '';
    writeFileSync(this.secretsFile, `${current}${name}="${value}"\n`, { mode: 0o600 });
    chmodSync(this.secretsFile, 0o600);
    process.env[name] = value;
    console.error(`Generated ${name} (testnet only) and saved it to ${this.secretsFile}.`);
  }

  saveAccount(account: string, record: AccountRecord): void {
    this.#prepare();
    writeFileSync(join(this.#folder, `${account}.json`), `${JSON.stringify(record, null, 2)}\n`);
  }

  account(account: string): AccountRecord | undefined {
    const file = join(this.#folder, `${account}.json`);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as AccountRecord) : undefined;
  }

  #prepare(): void {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.#folder, '.gitignore'), '*\n');
  }
}

/**
 * The key that submits transactions and pays their fees. It has no right over
 * an account's money. Created and funded by friendbot if there is none.
 */
export async function feeKey(network: Network, store: Store): Promise<Keypair> {
  const secret = process.env.FEE_PAYER_SECRET_KEY;
  if (secret) {
    try {
      return Keypair.fromSecret(secret);
    } catch {
      throw new CliError('FEE_PAYER_SECRET_KEY is not a Stellar secret key (S...).');
    }
  }
  const key = Keypair.random();
  store.addSecret('FEE_PAYER_SECRET_KEY', key.secret());
  await network.server.fundAddress(key.publicKey());
  return key;
}
