/** What every test of a command starts from. Nothing leaves the computer. */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { Keypair, rpc } from '@stellar/stellar-sdk';
import { run as runCommand } from '../src/main.ts';
import type { PasskeyPage } from '../src/passkey.ts';
import { Store } from '../src/store.ts';
import { FakeTestnet } from './fake-testnet.ts';

/** Variables that the command reads: never the developer's own. */
const VARIABLES = [
  'EMPTYENV_ACCOUNT_ID',
  'EMPTYENV_TEST_ISSUER_KEY',
  'EMPTYENV_TEST_OWNER_KEY',
  'FEE_PAYER_SECRET_KEY',
  'STELLAR_NETWORK_PASSPHRASE',
  'STELLAR_RPC_URL',
];

export interface Bench {
  network: FakeTestnet;
  folder: string;
  store: Store;
  /** Time spent waiting, in milliseconds: only pauses make it pass. */
  readonly elapsed: number;
  /** Every line shown to the user, on both outputs. */
  printed: string[];
  /** What the command tried to reach outside the test. */
  escapes: string[];
}

/**
 * Prepares a network, a new store and a fee key, without any real wait. Until
 * {@link stopBench}, connections, downloads, friendbot and programs all fail.
 */
export function startBench(): Bench {
  clearVariables();
  const escapes: string[] = [];
  const escape = (what: string) => {
    escapes.push(what);
    return new Error(`A test tried to reach the outside: ${what}`);
  };
  mock.method(globalThis, 'fetch', async (url: unknown) => {
    throw escape(`fetch ${url}`);
  });
  mock.method(rpc.Server.prototype, 'fundAddress', async () => {
    throw escape('friendbot');
  });
  mock.method(Socket.prototype, 'connect', function (this: Socket) {
    const error = escape('connection');
    // As a real failure: once the caller has had time to listen for it.
    setImmediate(() => this.destroy(error));
    return this;
  });
  mock.method(childProcess, 'spawn', (program: string) => {
    throw escape(`program ${program}`);
  });
  // Modules that import `spawn` by name see the replacement only after this.
  syncBuiltinESMExports();

  const network = new FakeTestnet();
  network.install();
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-'));
  const printed: string[] = [];
  for (const stream of ['log', 'error', 'warn'] as const) {
    mock.method(console, stream, (line: string) => printed.push(line));
  }
  let elapsed = 0;
  mock.method(performance, 'now', () => elapsed);
  mock.method(globalThis, 'setTimeout', (callback: () => void, ms = 0) => {
    elapsed += ms;
    return setImmediate(callback);
  });
  process.env.FEE_PAYER_SECRET_KEY = Keypair.random().secret();
  return {
    network,
    folder,
    store: new Store(folder),
    printed,
    escapes,
    get elapsed() {
      return elapsed;
    },
  };
}

/** Undoes {@link startBench}. Fails if anything tried to leave the test. */
export function stopBench({ folder, escapes }: Bench): void {
  mock.restoreAll();
  syncBuiltinESMExports();
  clearVariables();
  rmSync(folder, { recursive: true });
  assert.deepEqual(escapes, [], 'the test tried to reach the outside');
}

function clearVariables(): void {
  for (const name of VARIABLES) delete process.env[name];
}

/** For the commands that must not ask for a passkey. */
const NO_PAGE = {
  create: () => assert.fail('a passkey was asked for'),
  approve: () => assert.fail('a passkey was asked for'),
  close: async () => {},
} as unknown as PasskeyPage;

/** Runs a command. It never opens a browser: a test that needs a page gives one. */
export function run(args: string[], store: Store, page = NO_PAGE): Promise<string | undefined> {
  return runCommand(args, store, page);
}
