/** The whole deployment, in steps that can be interrupted and run again. */
import { CliError } from '../../cli/src/failure.ts';
import { vercelIssuer } from '../../cli/src/issuer.ts';
import { closeAccess } from './preview-access.ts';
import type { Progress } from './progress.ts';
import { SITE_PROJECT, SPIKE_PROJECT } from './projects.ts';
import { deploySite } from './publish.ts';
import { passSpike } from './spike.ts';
import type { Options, Tools } from './tools.ts';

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
  say('Checking the sign-in to Vercel. The first time, this downloads the Vercel CLI and can take a few minutes...');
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
