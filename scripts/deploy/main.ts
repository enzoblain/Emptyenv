/** One-command deployment: `npm run deploy` at the root of the repository. See `docs/deploy.md`. */
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CliError } from '../../cli/src/failure.ts';
import { testnet } from '../../cli/src/network.ts';
import { PasskeyOwner, PasskeyPage } from '../../cli/src/passkey.ts';
import { NoAnswer } from '../../cli/shared/patiently.ts';
import type { Passkeys } from './account.ts';
import { SITE_FILES, trackedFiles } from './files.ts';
import { plan } from './plan.ts';
import { Progress } from './progress.ts';
import { deployAll } from './steps.ts';
import { realVercel } from './vercel.ts';

const HELP = `npm run deploy -- [options]

  --dry-run                     print every step; sends and writes nothing
  --scope <team>                Vercel team, if you have several
  --measure-again               run the token spike once more; earlier results are kept
  --test-xlm                    pay test XLM if nobody sells test USDC
  --preview-transaction <hash>  refusal made by hand on the preview deployment

Run it again after an interruption: it continues, and never creates or pays twice.
Only a test payment older than 20 hours is made again, if the preview still needs one.`;

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');

function passkeyPage(): Passkeys {
  const page = new PasskeyPage();
  return {
    create: (name) => page.create(name),
    owner: (publicKey, credentialId) => new PasskeyOwner(page, publicKey, credentialId),
    close: (message) => page.close(message),
  };
}

async function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // The terminal would keep Ctrl+C for itself.
  terminal.on('SIGINT', () => process.kill(process.pid, 'SIGINT'));
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

async function main(): Promise<void> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean' },
        scope: { type: 'string' },
        'test-xlm': { type: 'boolean' },
        'measure-again': { type: 'boolean' },
        'preview-transaction': { type: 'string' },
      },
    }));
  } catch (error) {
    throw new CliError(`${(error as Error).message}\n\n${HELP}`);
  }
  const previewTransaction = values['preview-transaction'];
  if (previewTransaction !== undefined && !/^[0-9a-f]{64}$/.test(previewTransaction)) {
    throw new CliError('--preview-transaction needs the 64 characters of a transaction hash.');
  }
  if (values.help) return console.log(HELP);
  const progress = new Progress(join(root, '.emptyenv/deploy'));
  if (values['dry-run']) {
    const files = { spike: trackedFiles(root, ['spike']).length, site: trackedFiles(root, SITE_FILES).length };
    return console.log(plan(progress.steps, files));
  }
  const vercel = realVercel();
  const passkeys = passkeyPage();
  const interrupted = new Promise<void>((resolve) => {
    // Once each: a second Ctrl+C ends the program at once.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.once(signal, () => {
        console.log('\nStopping. Closing any temporary access first...');
        resolve();
      });
    }
  });
  try {
    await deployAll(
      { vercel, network: testnet(), fetch, passkeys, ask, say: (line) => console.log(line), root },
      progress,
      { scope: values.scope, testXlm: values['test-xlm'], measureAgain: values['measure-again'], previewTransaction },
      interrupted,
    );
    await passkeys.close('The site is deployed');
  } catch (error) {
    await passkeys.close('Stopped. See the terminal');
    throw error;
  }
}

try {
  await main();
} catch (error) {
  // The message only: network errors carry their whole request.
  console.error(`\n${error instanceof Error ? error.message : 'Unknown error.'}`);
  if (error instanceof NoAnswer) console.error('Testnet may be slow: https://status.stellar.org. Run npm run deploy again to continue.');
  if (!(error instanceof CliError || error instanceof NoAnswer)) console.error('Run npm run deploy again to continue.');
  process.exit(1);
}
