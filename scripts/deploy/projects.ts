/** The two Vercel projects: what they are made with, and how they are found again. */
import { CliError } from '../../cli/src/failure.ts';
import type { Progress, Project } from './progress.ts';
import type { Tools } from './tools.ts';

export const SPIKE_PROJECT = 'emptyenv-token-spike';
export const SITE_PROJECT = 'emptyenv-demo';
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

/** Finds or creates a project. One that this command did not create is never touched. */
export async function ensureProject({ vercel, say }: Tools, progress: Progress, kind: 'spike' | 'site'): Promise<string> {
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
export async function productionUrl({ vercel }: Tools, project: string): Promise<string> {
  const { domains } = (await vercel.api(`/v9/projects/${project}/domains?production=true&redirects=false&limit=100`)) as {
    domains: { name: string; verified?: boolean; redirect?: string | null; gitBranch?: string | null }[];
  };
  const usable = domains.filter(({ verified, redirect, gitBranch }) => verified !== false && !redirect && !gitBranch).map(({ name }) => name);
  // The one that Vercel gave works at once; a custom one may wait for its DNS.
  const chosen = usable.find((name) => name.endsWith('.vercel.app')) ?? usable[0];
  if (!chosen) throw new CliError('The project has no public address. Add a domain in its settings, then run the command again.');
  return `https://${chosen}`;
}
