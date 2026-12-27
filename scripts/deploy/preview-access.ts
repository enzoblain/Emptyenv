/** The temporary access to the protected previews: opened for one request, then revoked. */
import { CliError } from '../../cli/src/failure.ts';
import type { Progress } from './progress.ts';
import { SITE_PROJECT } from './projects.ts';
import { paths, type Vercel } from './vercel.ts';

/** Finds the temporary secrets that this command made, and only them. */
const BYPASS_NOTE = 'emptyenv deploy, temporary';
const REVOKE_ATTEMPTS = 3;

/**
 * Opens the project's protected deployments to this program only, with a
 * documented secret. The protection itself is not changed:
 * https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation
 *
 * @returns the header to send with each request
 */
export async function openAccess(vercel: Vercel, progress: Progress, project: string): Promise<Record<string, string>> {
  // Before the request: its answer can be lost.
  progress.save({ accessOpen: true });
  const { protectionBypass } = await vercel.api(paths.bypass(project), 'PATCH', { generate: { note: BYPASS_NOTE } });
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
export async function closeAccess(vercel: Vercel, progress: Progress): Promise<void> {
  const { site, accessOpen } = progress.steps;
  if (!site?.id) return;
  const project = site.id;
  // Without a confirmed sign-in, only what is on disk is known.
  let closed = !vercel.scope && !accessOpen;
  let gone = false;
  for (let attempt = 1; vercel.scope && !closed && attempt <= REVOKE_ATTEMPTS; attempt += 1) {
    try {
      const { projects } = (await vercel.api(paths.search(SITE_PROJECT))) as { projects: { id: string }[] };
      gone = !projects.some(({ id }) => id === project);
      if (gone) break;
      const left = async () => ours((await vercel.api(paths.project(project))).protectionBypass);
      for (const secret of await left()) {
        vercel.hide(secret);
        await vercel.api(paths.bypass(project), 'PATCH', { revoke: { secret, regenerate: false } });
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
