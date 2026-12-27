/** What every test of the deployment starts from. No real Vercel, network or browser. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { testnet as network } from '../../cli/src/network.ts';
import { TestOwner } from '../../cli/src/test-keys.ts';
import type { Passkeys } from '../deploy/account.ts';
import { Progress, type Steps } from '../deploy/progress.ts';
import { deployAll } from '../deploy/steps.ts';
import type { Options } from '../deploy/tools.ts';
import { Vercel } from '../deploy/vercel.ts';
import type { Stage } from '../../cli/shared/ledger.ts';
import { USDC } from '../../cli/shared/usdc.ts';
import { type Deployed, FakeSite } from './fake-site.ts';
import { FakeTestnet } from '../../cli/test/shared/fake-testnet.ts';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FAKE = fileURLToPath(new URL('./fake-vercel.js', import.meta.url));
export const USER = { username: 'someone', team: { slug: 'my-team' }, teams: [{ slug: 'my-team' }] };
/** Files that the deployment reads and writes. */
const FILES = [
  'package.json', 'demo/recorded.json', 'demo/vercel.json', 'docs/testnet.md', 'docs/token-spike.md', 'spike/package.json',
  'contracts/emptyenv_account.wasm',
];

/** One call of the Vercel CLI. */
interface Call {
  command: string;
  args: string[];
  input: string;
}

/** A small repository, a Vercel account and a testnet, all new. {@link stop} removes them. */
export class DeployBench implements Deployed {
  /** Holds the state of the fake Vercel, and the repository. */
  readonly folder = mkdtempSync(join(tmpdir(), 'emptyenv-fake-vercel-'));
  readonly root = join(this.folder, 'repository');
  readonly testnet = new FakeTestnet();
  readonly site = new FakeSite(this);
  /** Every line shown to the user, errors included. */
  printed: string[] = [];
  /** Passkeys created. */
  created = 0;
  /** Runs before the owner approves; throws to refuse. */
  approve: () => void = () => {};
  readonly #owner = new TestOwner(undefined, () => {});

  constructor() {
    for (const file of FILES) {
      mkdirSync(dirname(join(this.root, file)), { recursive: true });
      cpSync(join(ROOT, file), join(this.root, file));
    }
    // The repository holds results of the live site: start from none, to see which entries a run changes.
    const recorded = JSON.parse(this.read('demo/recorded.json')) as { tokens: string }[];
    writeFileSync(join(this.root, 'demo/recorded.json'), JSON.stringify(recorded.map((entry) => ({ ...entry, tokens: 'test issuer' }))));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
    execFileSync('git', ['init', '--quiet'], { cwd: this.root, env });
    execFileSync('git', ['add', '.'], { cwd: this.root, env });
    writeFileSync(join(this.root, 'demo/.env'), 'SECRET=not-tracked');

    process.env.FAKE_VERCEL = this.folder;
    // Must not reach the CLI: they could point it at another project.
    process.env.VERCEL_TOKEN = 'token-of-the-user';
    process.env.VERCEL_PROJECT_ID = 'prj_other';
    writeFileSync(join(this.folder, 'state.json'), JSON.stringify({ user: USER, projects: [], deployments: [] }));

    this.testnet.wasm = readFileSync(join(this.root, 'contracts/emptyenv_account.wasm'));
    this.testnet.sellsUsdc = true;
    this.testnet.install();
    mock.method(console, 'error', (line: string) => this.printed.push(line));
    // Every pause ends at once.
    mock.method(globalThis, 'setTimeout', (callback: () => void) => setImmediate(callback));
  }

  stop(): void {
    mock.restoreAll();
    for (const name of ['FAKE_VERCEL', 'VERCEL_TOKEN', 'VERCEL_PROJECT_ID']) delete process.env[name];
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** Runs the deployment, or continues it. */
  run(options: Options = {}, answer = 'yes', interrupted?: Promise<unknown>): Promise<void> {
    return deployAll(
      {
        vercel: new Vercel([process.execPath, FAKE]),
        network: network(),
        fetch: this.site.fetch,
        passkeys: this.#passkeys,
        ask: async () => answer,
        say: (line) => this.printed.push(line),
        root: this.root,
      },
      this.#progress(),
      options,
      interrupted,
    );
  }

  /** Checks that a run ends with this message, which the user then reads. */
  stops(work: Promise<void>, message: RegExp): Promise<void> {
    return assert.rejects(work, (error: Error) => {
      this.printed.push(error.message);
      assert.match(error.message, message);
      return true;
    });
  }

  /** What is saved on disk to continue. */
  get steps(): Steps {
    return this.#progress().steps;
  }

  /** Changes what is saved, as if an earlier run had stopped at another point. */
  setSteps(change: Partial<Record<keyof Steps, unknown>>): void {
    this.#progress().save(change as Partial<Steps>);
  }

  get progressFile(): string {
    return this.#progress().file;
  }

  /** Edits the file by hand, as a message can ask. */
  editProgress(edit: (steps: Record<string, unknown>) => void): void {
    const steps = JSON.parse(readFileSync(this.progressFile, 'utf8')) as Record<string, unknown>;
    edit(steps);
    writeFileSync(this.progressFile, JSON.stringify(steps));
  }

  /** A file of the repository. */
  read(file: string): string {
    return readFileSync(join(this.root, file), 'utf8');
  }

  /** Files that hold the results of the spike, oldest first. */
  spikeFiles(): string[] {
    return readdirSync(join(this.root, 'docs')).filter((name) => /^token-spike-.*\.json$/.test(name)).sort();
  }

  /** What the fake Vercel holds. */
  state(): any {
    return JSON.parse(readFileSync(join(this.folder, 'state.json'), 'utf8'));
  }

  setState(change: object): void {
    writeFileSync(join(this.folder, 'state.json'), JSON.stringify({ ...this.state(), ...change }));
  }

  project(name: string): any {
    return this.state().projects.find((one: { name: string }) => one.name === name);
  }

  /** Temporary accesses to the previews that are open. */
  bypasses(): string[] {
    return Object.keys(this.project('emptyenv-demo').bypass);
  }

  /**
   * Calls of the fake CLI so far. A test may read them while the CLI runs: the
   * file then exists before its first line, and only a line that ends is whole.
   */
  calls(): Call[] {
    const file = join(this.folder, 'calls.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as Call);
  }

  stage(): Stage & { recipient: string } {
    const { env } = this.project('emptyenv-demo');
    return {
      network: network(),
      account: env.EMPTYENV_ACCOUNT_ID.value,
      recipient: env.DEMO_RECIPIENT.value,
      feeKey: Keypair.fromSecret(env.FEE_PAYER_SECRET_KEY.value),
      token: (this.steps.token === 'XLM' ? Asset.native() : USDC).contractId(network().networkPassphrase),
    };
  }

  /** Checks the state after a complete deployment, however many runs it took. */
  assertDeployedOnce(): void {
    assert.deepEqual(this.state().projects.map(({ name }: { name: string }) => name), ['emptyenv-token-spike', 'emptyenv-demo']);
    assert.equal(this.testnet.deployed, 1, 'one account');
    assert.equal(this.created, 1, 'one passkey');
    assert.equal(this.site.paid, 1, 'one payment');
    assert.deepEqual(this.bypasses(), [], 'no access to previews is left open');
    const recorded = JSON.parse(this.read('demo/recorded.json')) as { step: string; tokens: string; result: string; transaction: string; at: string }[];
    assert.deepEqual(recorded.map(({ step, tokens }) => [step, tokens]), [['pay', 'Vercel'], ['steal', 'test issuer'], ['replay', 'test issuer'], ['preview', 'Vercel']]);
    assert.equal(recorded[3]!.result, 'refused, 18 WrongEnvironment');
    for (const { transaction, at } of recorded) {
      const line = this.read('docs/testnet.md').split('\n').find((text) => text.includes(transaction));
      assert.ok(line?.includes(at.slice(11, 19)), transaction);
    }
  }

  #progress(): Progress {
    return new Progress(join(this.root, '.emptyenv/deploy'));
  }

  readonly #passkeys: Passkeys = {
    create: async () => {
      this.created += 1;
      return { publicKey: this.#owner.publicKey, credentialId: 'credential' };
    },
    owner: () => ({
      publicKey: this.#owner.publicKey,
      approve: (hash, request) => {
        this.approve();
        return this.#owner.approve(hash, request);
      },
    }),
    close: async () => {},
  };
}
