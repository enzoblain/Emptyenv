/** The whole deployment, in steps that can be interrupted and run again. */
import { randomBytes } from 'node:crypto';
import { CliError } from '../../cli/src/failure.ts';
import { vercelIssuer } from '../../cli/src/issuer.ts';
import { type AccountTools, prepareAccount } from './account.ts';
import { recordSite, recordSpike, SITE_EVIDENCE } from './evidence.ts';
import { fingerprint, SITE_FILES, trackedFiles, withCopy } from './files.ts';
import type { Progress, Project, Recorded } from './progress.ts';
import { mismatches, type SpikeReport } from './report.ts';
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
  /** Refusal made by hand, if the preview could not be reached from here. */
  previewTransaction?: string | undefined;
}

/**
 * Deploys the spike, then the site, and checks both. Stops with a
 * {@link CliError} that says what to do; the next run continues from there.
 */
export async function deployAll(tools: Tools, progress: Progress, options: Options = {}): Promise<void> {
  const changed = new Set<string>();
  await confirmTeam(tools, progress, options.scope);
  await passSpike(tools, progress, changed);
  await deploySite(tools, progress, options, changed);
}

async function confirmTeam({ vercel, ask, say }: Tools, progress: Progress, wanted?: string): Promise<void> {
  const { steps } = progress;
  const user = await vercel.whoami();
  if (!user) throw new CliError('You are not signed in to Vercel. Sign in with: npx vercel login\nThen run this command again.');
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
  const known = progress.steps[kind];
  if (known?.id) return known.id;
  const { name } = CREATION[kind];
  const { projects } = (await vercel.api(`/v10/projects?search=${name}&limit=100`)) as {
    projects: { id: string; name: string; createdAt?: number }[];
  };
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

/** Public address of a project, which Vercel leaves outside the sign-in. */
async function productionUrl({ vercel }: Tools, project: string, deployed: string | undefined): Promise<string> {
  if (deployed) return deployed;
  const { targets } = await vercel.api(`/v9/projects/${project}`);
  const names = ((targets?.production?.alias ?? []) as string[]).filter((alias) => alias.endsWith('.vercel.app'));
  const [shortest] = names.sort((a, b) => a.length - b.length);
  if (!shortest) throw new CliError('Vercel did not give the public address of the deployment. Run the command again.');
  return `https://${shortest}`;
}

/** Applies the switch rule of `docs/token-spike.md`. Nothing else starts before it says to go on. */
async function passSpike(tools: Tools, progress: Progress, changed: Set<string>): Promise<void> {
  const { vercel, say, root } = tools;
  const { steps } = progress;
  if (steps.spikePassed) {
    say(`Token spike already passed on ${steps.spikePassed}.`);
    return;
  }
  const project = await ensureProject(tools, progress, 'spike');
  if (!steps.spikeKey) progress.save({ spikeKey: randomBytes(32).toString('hex') });
  const key = steps.spikeKey!;
  await vercel.addVariable(project, 'SPIKE_ACCESS_KEY', key, 'production', 'secret');
  say('Deploying the token spike...');
  const { productionUrl: deployed } = await withCopy(`${root}/spike`, trackedFiles(`${root}/spike`, ['.']), (folder) =>
    vercel.deploy(project, folder, 'production'),
  );
  const url = await productionUrl(tools, project, deployed);

  let report: SpikeReport | undefined;
  for (let run = 1; run <= SPIKE_RUNS; run += 1) {
    if (run > 1) await new Promise((resolve) => setTimeout(resolve, BETWEEN_RUNS_MS));
    say(`Measuring Vercel's tokens (run ${run}). This can take three minutes...`);
    report = await measure(tools, url, key, vercelIssuer(steps.team!));
    if (report.reexchange !== 'inconclusive') break;
  }
  const { reexchange } = report!;
  const problems = mismatches(report!);
  const conclusion =
    reexchange !== 'no'
      ? 'By the switch rule, OIDC is out: use Vercel KMS.'
      : problems.length > 0
        ? 'The contract does not accept this token as it is.'
        : 'OIDC is kept.';
  const day = new Date().toISOString().slice(0, 10);
  for (const file of recordSpike(root, report!, steps.team!, day, conclusion)) changed.add(file);
  const written = `The facts are in ${[...changed].join(' and ')}. No account and no site were created.`;
  const remove = `The spike is no longer needed. To remove it: npx vercel project delete ${SPIKE_PROJECT} --scope ${steps.team}`;
  if (reexchange !== 'no') {
    const why =
      reexchange === 'yes'
        ? 'Vercel exchanged a token already bound to one payment for a token bound to another. Tokens are public on the ledger, so anyone could pay with them.'
        : `${SPIKE_RUNS} runs could not show that Vercel refuses this, which the rule treats as a yes.`;
    throw new CliError(`STOP. ${why}\nThe rule in docs/token-spike.md says to switch to Vercel KMS before going on.\n${written}\n${remove}`);
  }
  if (problems.length > 0) {
    throw new CliError(`STOP. Vercel's token is safe to use, but the contract would refuse it:\n${problems.map((line) => `  - ${line}`).join('\n')}\n${written}\n${remove}`);
  }
  progress.save({ spikePassed: day });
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

async function deploySite(tools: Tools, progress: Progress, options: Options, changed: Set<string>): Promise<void> {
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
      const { productionUrl: deployed } = await withCopy(root, files, (folder) => vercel.deploy(project, folder, 'production'));
      progress.save({ liveUrl: await productionUrl(tools, project, deployed), deployed: print });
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
  recordSite(root, { url, account, payment, refusal });
  for (const file of SITE_EVIDENCE) changed.add(file);
  // The page shows what was just recorded.
  await publish();
  await checkSite(tools, url, expected, [refusal.transaction]);

  const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
  say(`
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

The keys of the fee key and the visitor wallet are in ${progress.folder} only. Keep that folder to run this command again.`);
}

/** Deploys a preview and has it try to pay. */
async function refusedPreview(tools: Tools, progress: Progress, project: string): Promise<string> {
  const { vercel, say, root } = tools;
  if (!progress.steps.previewUrl) {
    say('Deploying one preview...');
    const { url } = await withCopy(root, trackedFiles(root, SITE_FILES), (folder) => vercel.deploy(project, folder, 'preview'));
    progress.save({ previewUrl: url });
  }
  const url = progress.steps.previewUrl!;
  say('Asking the preview to pay...');
  try {
    return await withBypass(tools, project, (headers) => payFromPreview(tools, url, headers));
  } catch (error) {
    throw new CliError(`${error instanceof Error ? error.message : 'Unknown error.'}
If this continues, do this step by hand: open ${url} in the browser where you are signed in to Vercel, press "Pay from a preview deployment", copy the hash of the transaction, then run:
  npm run deploy -- --preview-transaction <hash>`);
  }
}

/**
 * Opens the project's protected deployments to this program only, with a
 * documented secret that is revoked right after. The protection itself is not
 * changed: https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation
 */
async function withBypass<T>({ vercel, say }: Tools, project: string, work: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const path = `/v1/projects/${project}/protection-bypass`;
  const ours = (bypasses: Record<string, { note?: string }> = {}) =>
    Object.keys(bypasses).filter((secret) => bypasses[secret]?.note === BYPASS_NOTE);
  const revoke = async (secrets: string[]) => {
    for (const secret of secrets) {
      vercel.hide(secret);
      await vercel.api(path, 'PATCH', { revoke: { secret, regenerate: false } });
    }
  };
  // Left by a run that was interrupted.
  await revoke(ours((await vercel.api(`/v9/projects/${project}`)).protectionBypass));
  const { protectionBypass } = await vercel.api(path, 'PATCH', { generate: { note: BYPASS_NOTE } });
  const secrets = ours(protectionBypass);
  try {
    if (!secrets[0]) throw new CliError('Vercel did not give a temporary access to the preview.');
    secrets.forEach((secret) => vercel.hide(secret));
    return await work({ 'x-vercel-protection-bypass': secrets[0] });
  } finally {
    await revoke(secrets).catch(() => {
      say(`WARNING: the temporary access to previews was not revoked. Remove "${BYPASS_NOTE}" in the settings of ${SITE_PROJECT}, Deployment Protection. The next run tries again.`);
    });
  }
}
