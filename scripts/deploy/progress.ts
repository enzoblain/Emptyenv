import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pending } from '../../cli/src/network.ts';

/** A Vercel project made by this command. */
export interface Project {
  /** When creation was about to be asked for, in milliseconds. */
  asked: number;
  id?: string;
}

/** A transaction read back from the ledger. */
export interface Recorded {
  transaction: string;
  ledger: number;
  /** Ledger close time, UTC. */
  at: string;
}

/** Everything needed to continue after an interruption. Each part is saved before it is used. */
export interface Steps {
  /** Vercel team, fixed by the first run. */
  team?: string;
  spike?: Project;
  spikeKey?: string;
  /** Day on which the report allowed OIDC. */
  spikePassed?: string;
  site?: Project;
  /** Testnet only. Secret keys of the fee key and of the visitor wallet. */
  feeKey?: string;
  wallet?: string;
  token?: 'USDC' | 'XLM';
  purchase?: Pending;
  owner?: { publicKey: string; credentialId: string };
  /** What the account is created with, so that a second attempt makes the same one. */
  creation?: { salt: string; keys: { kid: string; modulus: string }[] };
  account?: string;
  ownerChecked?: boolean;
  funded?: boolean;
  variablesSet?: boolean;
  /** Fingerprint of the files in production. */
  deployed?: string;
  liveUrl?: string;
  /** Authorized payment, sealed by the site: sending it twice pays once. */
  sealed?: string;
  payment?: Recorded;
  previewUrl?: string;
  refusal?: Recorded;
}

/** The steps already done, in a file that only this user can read. */
export class Progress {
  readonly folder: string;
  readonly steps: Steps;

  constructor(folder: string) {
    this.folder = folder;
    let saved: string | undefined;
    try {
      saved = readFileSync(this.#file, 'utf8');
    } catch {
      // First run.
    }
    this.steps = saved ? (JSON.parse(saved) as Steps) : {};
  }

  save(done: Partial<Steps>): void {
    Object.assign(this.steps, done);
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.folder, '.gitignore'), '*\n');
    // Replaced in one go: a half-written file would lose the keys.
    writeFileSync(`${this.#file}.new`, `${JSON.stringify(this.steps, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${this.#file}.new`, this.#file);
  }

  get #file(): string {
    return join(this.folder, 'progress.json');
  }
}
