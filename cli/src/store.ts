import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { CliError } from './failure.ts';
import { ensureFunded, type Network, type Pending } from './network.ts';

/** Environment variables that hold a secret. All are for testnet only. */
const SECRETS = ['FEE_PAYER_SECRET_KEY', 'EMPTYENV_TEST_OWNER_KEY', 'EMPTYENV_TEST_ISSUER_KEY'] as const;
export type SecretName = (typeof SECRETS)[number];

/** What later commands need to know about an account. Nothing here is secret. */
export interface AccountRecord {
  owner: 'passkey' | 'test';
  /** Which passkey to ask for. */
  credentialId?: string;
}

/** A transfer whose result was not known when it was sent. */
export type PendingTransfer = {
  /** The transfer in words. The same words mean the same transfer. */
  what: string;
  /** Where a person can look for it. */
  link: string;
} & (
  | Pending
  /** The owner's approval, from `AuthorizedCall.save()`: retries change the hash. */
  | { approval: string }
);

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
    writeFileSync(this.accountFile(account), `${JSON.stringify(record, null, 2)}\n`);
  }

  account(account: string): AccountRecord | undefined {
    const file = this.accountFile(account);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as AccountRecord) : undefined;
  }

  /** For an account that was not created after all. */
  forgetAccount(account: string): void {
    rmSync(this.accountFile(account), { force: true });
  }

  accountFile(account: string): string {
    return join(this.#folder, `${account}.json`);
  }

  /** Remembers a transfer before it is sent, so that no run sends it twice. */
  savePending(transfer: PendingTransfer): void {
    this.#prepare();
    writeFileSync(this.pendingFile, `${JSON.stringify(transfer, null, 2)}\n`, { mode: 0o600 });
  }

  pending(): PendingTransfer | undefined {
    return existsSync(this.pendingFile)
      ? (JSON.parse(readFileSync(this.pendingFile, 'utf8')) as PendingTransfer)
      : undefined;
  }

  clearPending(): void {
    rmSync(this.pendingFile, { force: true });
  }

  get pendingFile(): string {
    return join(this.#folder, 'pending-transfer.json');
  }

  #prepare(): void {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.#folder, '.gitignore'), '*\n');
  }
}

/**
 * The key that submits transactions and pays their fees. It has no right over
 * an account's money. Created if there is none. Friendbot funds it whenever it
 * has no account, so a failure of friendbot is repaired by the next command.
 */
export async function feeKey(network: Network, store: Store): Promise<Keypair> {
  const secret = process.env.FEE_PAYER_SECRET_KEY;
  let key: Keypair;
  try {
    key = secret ? Keypair.fromSecret(secret) : Keypair.random();
  } catch {
    throw new CliError('FEE_PAYER_SECRET_KEY is not a Stellar secret key (S...).');
  }
  if (!secret) store.addSecret('FEE_PAYER_SECRET_KEY', key.secret());
  await ensureFunded(network, key.publicKey());
  return key;
}
