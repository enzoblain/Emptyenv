/** The whole deployment, in steps that can be interrupted and run again. */
import { randomBytes } from 'node:crypto';
import { CliError } from '../../cli/src/failure.ts';
import { vercelIssuer } from '../../cli/src/issuer.ts';
import { type AccountTools, prepareAccount } from './account.ts';
import { recordedSpikes, recordSite, recordSpikes, SITE_EVIDENCE } from './evidence.ts';
import { fingerprint, SITE_FILES, trackedFiles, withCopy } from './files.ts';
import type { Progress, Project, Recorded } from './progress.ts';
import { publishable, type SpikeReport, stopReason } from './report.ts';
import { checkRefusal, checkSite, FORBIDDEN, payFromPreview, payOnce } from './site.ts';
import type { Vercel } from './vercel.ts';

export const SPIKE_PROJECT = 'emptyenv-token-spike';
export const SITE_PROJECT = 'emptyenv-demo';
export const BOTH = 'production,preview';
/** Finds the temporary secrets that this command made, and only them. */
const BYPASS_NOTE = 'emptyenv deploy, temporary';

const SPIKE_RUNS = 3;
const SPIKE_TIMEOUT_MS = 200_000;
const BETWEEN_RUNS_MS = 30_000;
/** The preview copies a payment of the last day: older than this, make another. */
const PAYMENT_KEPT_MS = 20 * 3_600_000;
const REVOKE_ATTEMPTS = 3;
const CLOCK_MARGIN_MS = 5 * 60_000;

/** Settings of each project, sent after its creation. */
export const SETTINGS = {
  spike: { nodeVersion: '24.x', oidcTokenConfig: { issuerMode: 'team' } },
  site: {
    nodeVersion: '24.x',
    sourceFilesOutsideRootDirectory: true,
    autoExposeSystemEnvs: true,
    oidcTokenConfig: { issuerMode: 'team' },
  },
};
export const CREATION = {
  spike: { name: SPIKE_PROJECT },
  site: { name: SITE_PROJECT, framework: 'nextjs', rootDirectory: 'demo' },
};

export interface Tools extends AccountTools {
  vercel: Vercel;
  /** Asks the person at the terminal. */
  ask: (question: string) => Promise<string>;
}

export interface Options {
  scope?: string | undefined;
  testXlm?: boolean | undefined;
  /** Runs the token spike once more, whatever it said before. */
  measureAgain?: boolean | undefined;
  /** Refusal made by hand, if the preview could not be reached from here. */
  previewTransaction?: string | undefined;
}

/**
 * Deploys the spike, then the site, and checks both. Stops with a
 * {@link CliError} that says what to do; the next run continues from there.
 * However it ends, the temporary access to previews is closed first, or the
 * user is told where to remove it.
 *
 * @param interrupted - resolves when the user wants to stop, as with Ctrl+C
 */
export async function deployAll(
  tools: Tools,
  progress: Progress,
  options: Options = {},
  interrupted: Promise<unknown> = new Promise(() => {}),
): Promise<void> {
  const work = steps(tools, progress, options);
  // After an interruption nobody waits for it any more.
  work.catch(() => {});
  let summary: string | undefined;
  let failure: unknown;
  try {
    summary = await Promise.race([
      work,
      interrupted.then(() => {
        throw new CliError('Interrupted. Run the command again to continue.');
      }),
    ]);
  } catch (error) {
    failure = error;
  }
  try {
    await closeAccess(await tools.vercel.takeOver(), progress);
  } catch (error) {
    if (!failure) throw error;
    tools.say(`WARNING: ${(error as Error).message}`);
  }
  if (failure) throw failure;
  tools.say(summary!);
}

async function steps(tools: Tools, progress: Progress, options: Options): Promise<string> {
  const changed = new Set<string>();
  await confirmTeam(tools, progress, options.scope);
  // Left by a run that could not close it.
  await closeAccess(tools.vercel, progress);
  await passSpike(tools, progress, options.measureAgain ?? false, changed);
  return deploySite(tools, progress, options, changed);
}

async function confirmTeam({ vercel, ask, say }: Tools, progress: Progress, wanted?: string): Promise<void> {
  const { steps } = progress;
  const user = await vercel.whoami();
  const team = wanted ?? steps.team ?? user.team ?? (user.teams.length === 1 ? user.teams[0] : undefined);
  if (!team) throw new CliError(`You belong to several Vercel teams. Choose one: npm run deploy -- --scope <team>\nTeams: ${user.teams.join(', ')}`);
  if (!user.teams.includes(team) && user.team !== team) throw new CliError(`${user.username} is not in the Vercel team ${team}.`);
  if (steps.team && steps.team !== team) {
    throw new CliError(`An earlier run used the team ${steps.team}. An account trusts one team for good, so continue with it, or delete ${progress.folder} to start over.`);
  }
  vercelIssuer(team);
  vercel.scope = team;
  say(`Signed in to Vercel as ${user.username}. Team: ${team}`);
  if (steps.team) {
    say('Continuing an earlier run.');
    return;
  }
  say(`
This will create, in the Vercel team ${team}:
  - the project ${SPIKE_PROJECT}: one function that measures Vercel's tokens
  - the project ${SITE_PROJECT}: the public demo site, one preview, three variables
and on Stellar testnet, with test money only:
  - a fee key, a visitor wallet and the account of the site, owned by a passkey that you create
It writes facts into docs/ and demo/recorded.json. It commits and pushes nothing.
`);
  if ((await ask('Continue? Type yes: ')).trim().toLowerCase() !== 'yes') throw new CliError('Nothing was created.');
  progress.save({ team });
}

/** Finds or creates a project. One that this command did not create is never touched. */
async function ensureProject({ vercel, say }: Tools, progress: Progress, kind: 'spike' | 'site'): Promise<string> {
  let known = progress.steps[kind];
  const { name } = CREATION[kind];
  const { projects } = (await vercel.api(`/v10/projects?search=${name}&limit=100`)) as {
    projects: { id: string; name: string; createdAt?: number }[];
  };
  if (known?.id) {
    if (projects.some(({ id }) => id === known!.id)) return known.id;
    if (kind === 'site') {
      throw new CliError(
        `The project ${name} was deleted or renamed. The account only trusts that project. If you renamed it, give it its name back. If you deleted it, delete ${progress.folder} to start over with a new account.`,
      );
    }
    // Deleting the spike after a measurement is what this command advises.
    known = undefined;
  }
  const existing = projects.find((project) => project.name === name);
  if (existing && !(known && (existing.createdAt ?? 0) >= known.asked - CLOCK_MARGIN_MS)) {
    throw new CliError(`The team already has a project named ${name} that this command did not create. Rename or delete it, then run the command again.`);
  }
  const asked: Project = known ?? { asked: Date.now() };
  progress.save({ [kind]: asked });
  const { id } = existing ?? ((await vercel.api('/v11/projects', 'POST', CREATION[kind])) as { id?: string });
  if (!id) throw new CliError(`Vercel did not give the id of ${name}. Run the command again.`);
  await vercel.api(`/v9/projects/${id}`, 'PATCH', SETTINGS[kind]);
  progress.save({ [kind]: { ...asked, id } });
  say(`Vercel project ready: ${name}`);
  return id;
}

/**
 * Public address of a project. Only the project's own domains are outside the
 * sign-in: the names that Vercel generates for each deployment or team are not
 * in this list, but the CLI may answer with one of them.
 */
async function productionUrl({ vercel }: Tools, project: string): Promise<string> {
  const { domains } = (await vercel.api(`/v9/projects/${project}/domains?production=true&redirects=false&limit=100`)) as {
    domains: { name: string; verified?: boolean; redirect?: string | null; gitBranch?: string | null }[];
  };
  const usable = domains.filter(({ verified, redirect, gitBranch }) => verified !== false && !redirect && !gitBranch).map(({ name }) => name);
  // The one that Vercel gave works at once; a custom one may wait for its DNS.
  const chosen = usable.find((name) => name.endsWith('.vercel.app')) ?? usable[0];
  if (!chosen) throw new CliError('The project has no public address. Add a domain in its settings, then run the command again.');
  return `https://${chosen}`;
}

/** Applies the switch rule of `docs/token-spike.md`. Nothing else starts before it says to go on. */
async function passSpike(tools: Tools, progress: Progress, again: boolean, changed: Set<string>): Promise<void> {
  const { vercel, say, root } = tools;
  const { steps } = progress;
  const remove = `The spike is no longer needed. To remove it: npx vercel project delete ${SPIKE_PROJECT} --scope ${steps.team}`;
  // From both places: one may have been deleted or never committed.
  const history = () => {
    const all = new Map([...recordedSpikes(root), ...(steps.measured ?? [])].map((one) => [one.file, one]));
    return [...all.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  };
  const conclude = () => {
    const files = recordSpikes(root, history(), steps.team!);
    for (const file of files) changed.add(file);
    const reason = stopReason(history());
    if (!reason) return;
    const made = steps.site?.id
      ? `The site and the account of an earlier run still exist: delete the project ${SITE_PROJECT} to take the site down.`
      : 'No account and no site were created.';
    throw new CliError(`STOP. ${reason}\nThe facts are in ${files.join(' and ')}. ${made}\n${remove}\nThis result is kept: running the command again stops here. To measure once more: npm run deploy -- --measure-again`);
  };
  if (!again && (steps.measured || stopReason(history()))) {
    conclude();
    say('The token spike already passed.');
    return;
  }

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
    break;
  }
  conclude();
  say(`Go: a token bound to one payment cannot be exchanged for another, and the contract can read it.\n${remove}`);
}

async function measure({ fetch }: Tools, url: string, key: string, issuer: string): Promise<SpikeReport> {
  const response = await fetch(`${url}/api/token-spike`, {
    headers: { authorization: `Bearer ${key}`, 'x-expected-issuer': issuer },
    redirect: 'manual',
    signal: AbortSignal.timeout(SPIKE_TIMEOUT_MS),
  }).catch(() => undefined);
  const body = (await response?.json().catch(() => undefined)) as (SpikeReport & { error?: string }) | undefined;
  if (!response?.ok || !body?.reexchange || !body.platformToA) {
    throw new CliError(`The token spike did not report (${body?.error ?? `HTTP ${response?.status ?? 'no answer'}`}). Run the command again.`);
  }
  return body;
}

async function deploySite(tools: Tools, progress: Progress, options: Options, changed: Set<string>): Promise<string> {
  const { vercel, say, root } = tools;
  const { steps } = progress;
  const project = await ensureProject(tools, progress, 'site');
  const { account, recipient, feeKey } = await prepareAccount(tools, progress, project, options.testXlm ?? false);
  vercel.hide(feeKey.secret());

  if (!steps.variablesSet) {
    await vercel.addVariable(project, 'EMPTYENV_ACCOUNT_ID', account, BOTH, 'config');
    await vercel.addVariable(project, 'DEMO_RECIPIENT', recipient, BOTH, 'config');
    await vercel.addVariable(project, 'FEE_PAYER_SECRET_KEY', feeKey.secret(), BOTH, 'secret');
    progress.save({ variablesSet: true });
    say('The three variables are set for production and preview.');
  }
  const forbidden = (await vercel.variableNames(project)).filter((name) => FORBIDDEN.includes(name));
  if (forbidden.length > 0) throw new CliError(`Remove ${forbidden.join(' and ')} from the project ${SITE_PROJECT}: test settings must not be deployed.`);

  const expected = { account, recipient, issuer: vercelIssuer(steps.team!) };
  const publish = async () => {
    const files = trackedFiles(root, SITE_FILES);
    const print = fingerprint(root, files);
    if (steps.deployed !== print || !steps.liveUrl) {
      say('Deploying the site to production...');
      await withCopy(root, files, (folder) => vercel.deploy(project, folder, 'production'));
      progress.save({ liveUrl: await productionUrl(tools, project), deployed: print });
    }
    return steps.liveUrl!;
  };

  const url = await publish();
  await checkSite(tools, url, expected);
  say(`The site is live and uses Vercel's tokens: ${url}`);
  if (!steps.refusal) {
    if (steps.payment && Date.now() - Date.parse(steps.payment.at) > PAYMENT_KEPT_MS) progress.save({ payment: undefined });
    if (!steps.payment) {
      say('Making one payment on the live site...');
      await payOnce(tools, progress, url, account);
    }
    const transaction = options.previewTransaction ?? (await refusedPreview(tools, progress, project));
    progress.save({ refusal: await checkRefusal(tools, transaction, account) });
  }
  const { payment, refusal } = steps as { payment: Recorded; refusal: Recorded };
  recordSite(root, { url, account, token: `test ${steps.token}`, payment, refusal });
  for (const file of SITE_EVIDENCE) changed.add(file);
  // The page shows what was just recorded.
  await publish();
  await checkSite(tools, url, expected, [refusal.transaction]);

  const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
  return `
Done. Live site: ${url}

Checked on the live site and on the ledger:
  - a payment with a token from Vercel: ${link(payment.transaction)}
  - a preview deployment refused, 18 WrongEnvironment: ${link(refusal.transaction)}
  - the page names account ${account} and the issuer ${expected.issuer}; no test setting is deployed

Files changed: ${[...changed].join(', ')}
To put them in a pull request, after adding the live link to README.md:
  git switch -c docs/demo-live
  git add README.md docs demo/recorded.json
  git commit -m "docs(demo): record the live site"
  git push -u origin docs/demo-live
  gh pr create --fill

The keys of the fee key and the visitor wallet are in ${progress.folder} only. Keep that folder to run this command again.`;
}

/** Deploys a preview and has it try to pay. */
async function refusedPreview(tools: Tools, progress: Progress, project: string): Promise<string> {
  const { vercel, say, root } = tools;
  const tracked = trackedFiles(root, SITE_FILES);
  const files = fingerprint(root, tracked);
  if (progress.steps.preview?.files !== files) {
    say('Deploying one preview...');
    const url = await withCopy(root, tracked, (folder) => vercel.deploy(project, folder, 'preview'));
    progress.save({ preview: { url, files } });
  }
  const { url } = progress.steps.preview!;
  say('Asking the preview to pay...');
  try {
    const headers = await openAccess(vercel, progress, project);
    try {
      return await payFromPreview(tools, url, headers);
    } catch (error) {
      // Its code or its variables may be wrong: the next run makes another.
      progress.save({ preview: undefined });
      throw error;
    }
  } catch (error) {
    throw new CliError(`${error instanceof Error ? error.message : 'Unknown error.'}
If this continues, do this step by hand: open ${url} in the browser where you are signed in to Vercel, press "Pay from a preview deployment", copy the hash of the transaction, then run:
  npm run deploy -- --preview-transaction <hash>`);
  } finally {
    // Now, and not only at the end: later deployments would receive the secret.
    await closeAccess(vercel, progress);
  }
}

/**
 * Opens the project's protected deployments to this program only, with a
 * documented secret. The protection itself is not changed:
 * https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation
 *
 * @returns the header to send with each request
 */
async function openAccess(vercel: Vercel, progress: Progress, project: string): Promise<Record<string, string>> {
  // Before the request: its answer can be lost.
  progress.save({ accessOpen: true });
  const { protectionBypass } = await vercel.api(`/v1/projects/${project}/protection-bypass`, 'PATCH', { generate: { note: BYPASS_NOTE } });
  const [secret] = ours(protectionBypass);
  if (!secret) throw new CliError('Vercel did not give a temporary access to the preview.');
  vercel.hide(secret);
  return { 'x-vercel-protection-bypass': secret };
}

/** Secrets that this command made. */
const ours = (bypasses: Record<string, { note?: string }> = {}) =>
  Object.keys(bypasses).filter((secret) => bypasses[secret]?.note === BYPASS_NOTE);

/**
 * Revokes every access that this command made, then looks again.
 *
 * @throws {CliError} saying where to remove it by hand, if one may remain
 */
async function closeAccess(vercel: Vercel, progress: Progress): Promise<void> {
  const { site, accessOpen } = progress.steps;
  if (!site?.id) return;
  // Without a confirmed sign-in, only what is on disk is known.
  let closed = !vercel.scope && !accessOpen;
  let gone = false;
  for (let attempt = 1; vercel.scope && !closed && attempt <= REVOKE_ATTEMPTS; attempt += 1) {
    try {
      const { projects } = (await vercel.api(`/v10/projects?search=${SITE_PROJECT}&limit=100`)) as { projects: { id: string }[] };
      gone = !projects.some(({ id }) => id === site.id);
      if (gone) break;
      const left = async () => ours((await vercel.api(`/v9/projects/${site.id}`)).protectionBypass);
      for (const secret of await left()) {
        vercel.hide(secret);
        await vercel.api(`/v1/projects/${site.id}/protection-bypass`, 'PATCH', { revoke: { secret, regenerate: false } });
      }
      closed = (await left()).length === 0;
    } catch {
      // Tried again, then explained.
    }
  }
  // Deleted or renamed. The step that needs the project explains it.
  if (gone && !accessOpen) return;
  if (!closed) {
    throw new CliError(
      `A temporary access to the previews of ${SITE_PROJECT} may remain. Run the command again to remove it, or remove it by hand on vercel.com: project ${SITE_PROJECT}, Settings, Deployment Protection, Protection Bypass for Automation, "${BYPASS_NOTE}".${gone ? ` If you deleted the project, the access is gone too: delete ${progress.folder}.` : ''}`,
    );
  }
  if (accessOpen) progress.save({ accessOpen: false });
}
