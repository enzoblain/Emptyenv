/** The public site: its account, its variables, its deployment and its evidence. */
import type { Keypair } from '@stellar/stellar-sdk';
import { transactionLink } from '../../cli/src/explorer.ts';
import { CliError } from '../../cli/src/failure.ts';
import { vercelIssuer } from '../../cli/src/issuer.ts';
import { prepareAccount } from './account.ts';
import { recordSite, SITE_EVIDENCE } from './evidence.ts';
import { fingerprint, SITE_FILES, trackedFiles, withCopy } from './files.ts';
import { refusedPreview } from './preview.ts';
import type { Progress, Recorded } from './progress.ts';
import { ensureProject, productionUrl, SITE_PROJECT } from './projects.ts';
import { checkRefusal, checkSite, FORBIDDEN, payOnce } from './site.ts';
import type { Options, Tools } from './tools.ts';

/** Where the site's variables are set. */
export const BOTH = 'production,preview';
/** The preview copies a payment of the last day: older than this, make another. */
const PAYMENT_KEPT_MS = 20 * 3_600_000;

/**
 * Creates the account, puts the site online, checks it, and records one payment
 * and the refusal of a preview. What an earlier run did is not done again.
 *
 * @param changed - receives the files of the repository that were written
 * @returns what to tell the user at the end
 */
export async function deploySite(tools: Tools, progress: Progress, options: Options, changed: Set<string>): Promise<string> {
  const { vercel, say, root } = tools;
  const { steps } = progress;
  const project = await ensureProject(tools, progress, 'site');
  const { account, recipient, feeKey } = await prepareAccount(tools, progress, project, options.testXlm ?? false);
  vercel.hide(feeKey.secret());
  await setVariables(tools, progress, project, { account, recipient, feeKey });

  const expected = { account, recipient, issuer: vercelIssuer(steps.team!) };

  const url = await publish(tools, progress, project);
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
  await publish(tools, progress, project);
  await checkSite(tools, url, expected, [refusal.transaction]);

  return summary({ url, account, issuer: expected.issuer, payment, refusal }, [...changed], progress.folder);
}

/** Gives the site its three variables, once, and refuses the test settings that someone may have added. */
async function setVariables(
  { vercel, say }: Tools,
  progress: Progress,
  project: string,
  { account, recipient, feeKey }: { account: string; recipient: string; feeKey: Keypair },
): Promise<void> {
  if (!progress.steps.variablesSet) {
    await vercel.addVariable(project, 'EMPTYENV_ACCOUNT_ID', account, BOTH, 'config');
    await vercel.addVariable(project, 'DEMO_RECIPIENT', recipient, BOTH, 'config');
    await vercel.addVariable(project, 'FEE_PAYER_SECRET_KEY', feeKey.secret(), BOTH, 'secret');
    progress.save({ variablesSet: true });
    say('The three variables are set for production and preview.');
  }
  const forbidden = (await vercel.variableNames(project)).filter((name) => FORBIDDEN.includes(name));
  if (forbidden.length > 0) throw new CliError(`Remove ${forbidden.join(' and ')} from the project ${SITE_PROJECT}: test settings must not be deployed.`);
}

/**
 * Deploys the site to production if its files changed since the last time.
 *
 * @returns its public address
 */
async function publish(tools: Tools, progress: Progress, project: string): Promise<string> {
  const { vercel, say, root } = tools;
  const { steps } = progress;
  const files = trackedFiles(root, SITE_FILES);
  const print = fingerprint(root, files);
  if (steps.deployed !== print || !steps.liveUrl) {
    say('Deploying the site to production...');
    await withCopy(root, files, (folder) => vercel.deploy(project, folder, 'production'));
    progress.save({ liveUrl: await productionUrl(tools, project), deployed: print });
  }
  return steps.liveUrl!;
}

/** @param keys - folder that holds the keys */
function summary(
  live: { url: string; account: string; issuer: string; payment: Recorded; refusal: Recorded },
  changed: string[],
  keys: string,
): string {
  return `
Done. Live site: ${live.url}

Checked on the live site and on the ledger:
  - a payment with a token from Vercel: ${transactionLink(live.payment.transaction)}
  - a preview deployment refused, 18 WrongEnvironment: ${transactionLink(live.refusal.transaction)}
  - the page names account ${live.account} and the issuer ${live.issuer}; no test setting is deployed

Files changed: ${changed.join(', ')}
To put them in a pull request, after adding the live link to README.md:
  git switch -c docs/demo-live
  git add README.md docs demo/recorded.json
  git commit -m "docs(demo): record the live site"
  git push -u origin docs/demo-live
  gh pr create --fill

The keys of the fee key and the visitor wallet are in ${keys} only. Keep that folder to run this command again.`;
}
