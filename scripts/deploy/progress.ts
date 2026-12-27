import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pending } from '../../cli/src/network.ts';
import type { Measured } from './report.ts';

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
  /** Amount asked, such as `0.1`. */
  amount: string;
}

/** Everything needed to continue after an interruption. Each part is saved before it is used. */
export interface Steps {
  /** Vercel team, fixed by the first run. */
  team?: string;
  spike?: Project;
  spikeKey?: string;
  /** Inconclusive runs in a row, of the measurement in progress. */
  unclearRuns?: number;
  /** Every result of the spike, oldest first. None is ever replaced. */
  measured?: Measured[];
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
  /** A preview that has not failed. */
  preview?: { url: string; files: string };
  /** A temporary access to previews may exist: set before it is asked for, cleared once it is known to be gone. */
  accessOpen?: boolean;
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
      saved = readFileSync(this.file, 'utf8');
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
    writeFileSync(`${this.file}.new`, `${JSON.stringify(this.steps, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }

  /** Holds the keys too: a message may name it, never ask to delete it. */
  get file(): string {
    return join(this.folder, 'progress.json');
  }
}
