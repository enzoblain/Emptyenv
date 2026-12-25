/**
 * Runs the site on this computer: `npm run site` at the root of the repository.
 * It makes a new account on testnet with throwaway keys. They live in the
 * memory of this command and of the site, and are gone when it stops.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setUp } from './setup.ts';

const DEFAULT_PORT = '3219';
const HOST = '127.0.0.1';
const FOLDER = fileURLToPath(new URL('..', import.meta.url));
const NEXT = fileURLToPath(new URL('dist/bin/next', import.meta.resolve('next/package.json')));

const port = process.env.PORT || DEFAULT_PORT;
let child: ChildProcess | undefined;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    child?.kill();
    process.exit(0);
  });
}

console.log('TEST TOKENS: this site gets its identity tokens from a local test issuer, not from Vercel.\n');
try {
  if (!/^\d+$/.test(port) || !(await isFree(Number(port)))) {
    throw new Error(`Port ${port} is not available. Choose another one: PORT=3220 npm run site`);
  }
  console.log('Making a new account on Stellar testnet and building the site. This takes about a minute.');
  const building = build();
  // Handled below. Without this, a build that fails first would end the process.
  building.catch(() => {});
  const variables = await setUp((line) => console.log(`  ${line}`));
  await building;
  child = next(['start', '--port', port, '--hostname', HOST], variables, 'inherit');
  console.log(`\nThe site is on http://localhost:${port}. Press Ctrl+C to stop it.\n`);
  child.once('exit', (code) => process.exit(code ?? 1));
} catch (error) {
  // The message only: network errors carry their whole request.
  console.error(`\nThe site did not start. ${error instanceof Error ? error.message : 'Unknown error.'}`);
  child?.kill();
  process.exit(1);
}

/** Starts Next.js with these variables and nothing else from this computer: the site lists what it finds. */
function next(args: string[], variables: Record<string, string>, output: 'inherit' | 'pipe'): ChildProcess {
  const { PATH = '', HOME = '', STELLAR_RPC_URL } = process.env;
  return spawn(process.execPath, [NEXT, ...args], {
    cwd: FOLDER,
    env: { PATH, HOME, NEXT_TELEMETRY_DISABLED: '1', ...(STELLAR_RPC_URL && { STELLAR_RPC_URL }), ...variables } as unknown as NodeJS.ProcessEnv,
    stdio: ['ignore', output, output],
  });
}

function build(): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = '';
    child = next(['build'], {}, 'pipe');
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk) => (output += chunk));
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`next build failed:\n${output}`))));
  });
}

function isFree(wanted: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(wanted, HOST, () => server.close(() => resolve(true)));
  });
}
