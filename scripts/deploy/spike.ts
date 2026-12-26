/** Measures Vercel's tokens with the token spike, before anything else is made. */
import { randomBytes } from 'node:crypto';
import { CliError } from '../../cli/src/failure.ts';
import { vercelIssuer } from '../../cli/src/issuer.ts';
import { recordedSpikes, recordSpikes } from './evidence.ts';
import { trackedFiles, withCopy } from './files.ts';
import type { Progress, Steps } from './progress.ts';
import { ensureProject, productionUrl, SITE_PROJECT, SPIKE_PROJECT } from './projects.ts';
import { type Measured, publishable, type SpikeReport, stopReason } from './report.ts';
import { asksForSignIn, notPublic } from './site.ts';
import type { Tools } from './tools.ts';
import { VERCEL_CLI } from './vercel.ts';

const SPIKE_RUNS = 3;
const SPIKE_TIMEOUT_MS = 200_000;
const BETWEEN_RUNS_MS = 30_000;

/**
 * Applies the switch rule of `docs/token-spike.md`. Nothing else starts before
 * it says to go on.
 *
 * @param again - measures once more, whatever the earlier results
 * @param changed - receives the files of the repository that were written
 * @throws {CliError} if the rule, or the contract, says to stop
 */
export async function passSpike(tools: Tools, progress: Progress, again: boolean, changed: Set<string>): Promise<void> {
  const { say, root } = tools;
  const { steps } = progress;
  if (!again && (steps.measured || stopReason(history(root, steps)))) {
    conclude(root, steps, changed);
    say('The token spike already passed.');
    return;
  }
  await runSpike(tools, progress);
  conclude(root, steps, changed);
  say(`Go: a token bound to one payment cannot be exchanged for another, and the contract can read it.\n${removal(steps)}`);
}

const removal = ({ team }: Steps) =>
  `The spike is no longer needed. To remove it: npx ${VERCEL_CLI} project delete ${SPIKE_PROJECT} --scope ${team}`;

/** Every result, oldest first. From both places: one may have been deleted or never committed. */
function history(root: string, { measured = [] }: Steps): Measured[] {
  const all = new Map([...recordedSpikes(root), ...measured].map((one) => [one.file, one]));
  return [...all.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** Writes the results into the repository, then stops if they say so. */
function conclude(root: string, steps: Steps, changed: Set<string>): void {
  const results = history(root, steps);
  const files = recordSpikes(root, results, steps.team!);
  for (const file of files) changed.add(file);
  const reason = stopReason(results);
  if (!reason) return;
  const made = steps.site?.id
    ? `The site and the account of an earlier run still exist: delete the project ${SITE_PROJECT} to take the site down.`
    : 'No account and no site were created.';
  throw new CliError(`STOP. ${reason}\nThe facts are in ${files.join(' and ')}. ${made}\n${removal(steps)}\nThis result is kept: running the command again stops here. To measure once more: npm run deploy -- --measure-again`);
}

/** Deploys the spike and measures until the result is clear, or was unclear too often. */
async function runSpike(tools: Tools, progress: Progress): Promise<void> {
  const { vercel, say, root } = tools;
  const { steps } = progress;
  const project = await ensureProject(tools, progress, 'spike');
  if (!steps.spikeKey) progress.save({ spikeKey: randomBytes(32).toString('hex') });
  const key = steps.spikeKey!;
  await vercel.addVariable(project, 'SPIKE_ACCESS_KEY', key, 'production', 'secret');
  say('Deploying the token spike...');
  await withCopy(`${root}/spike`, trackedFiles(`${root}/spike`, ['.']), (folder) => vercel.deploy(project, folder, 'production'));
  const url = await productionUrl(tools, project);
  for (let run = (steps.unclearRuns ?? 0) + 1; ; run += 1) {
    say(`Measuring Vercel's tokens (run ${run}). This can take three minutes...`);
    const report = await measure(tools, url, key, vercelIssuer(steps.team!));
    if (report.reexchange === 'inconclusive' && run < SPIKE_RUNS) {
      progress.save({ unclearRuns: run });
      await new Promise((resolve) => setTimeout(resolve, BETWEEN_RUNS_MS));
      continue;
    }
    publishable(report, steps.team!);
    // Kept before anything else: an interruption must not lose a "yes".
    const file = `token-spike-${new Date().toISOString().slice(0, 19).replaceAll(/[T:]/g, '-')}.json`;
    progress.save({ measured: [...(steps.measured ?? []), { file, report }], unclearRuns: 0 });
    return;
  }
}

async function measure({ fetch }: Tools, url: string, key: string, issuer: string): Promise<SpikeReport> {
  const response = await fetch(`${url}/api/token-spike`, {
    headers: { authorization: `Bearer ${key}`, 'x-expected-issuer': issuer },
    redirect: 'manual',
    signal: AbortSignal.timeout(SPIKE_TIMEOUT_MS),
  }).catch(() => undefined);
  const body = (await response?.json().catch(() => undefined)) as (SpikeReport & { error?: string }) | undefined;
  // The function itself always answers in JSON.
  if (response && !body && asksForSignIn(response)) throw new CliError(notPublic(url));
  if (!response?.ok || !body?.reexchange || !body.platformToA) {
    throw new CliError(`The token spike did not report (${body?.error ?? `HTTP ${response?.status ?? 'no answer'}`}). Run the command again.`);
  }
  return body;
}
