/** The preview deployment whose payment the account must refuse. */
import { CliError } from '../../cli/src/failure.ts';
import { fingerprint, SITE_FILES, trackedFiles, withCopy } from './files.ts';
import { closeAccess, openAccess } from './preview-access.ts';
import type { Progress } from './progress.ts';
import { payFromPreview } from './site.ts';
import type { Tools } from './tools.ts';

/**
 * Deploys a preview, unless one already has the same files, and has it try to
 * pay. The temporary access that it needs is revoked before this returns.
 *
 * @returns the refused transaction
 * @throws {CliError} with the same step to do by hand
 */
export async function refusedPreview(tools: Tools, progress: Progress, project: string): Promise<string> {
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
