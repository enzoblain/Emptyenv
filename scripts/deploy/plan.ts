import { formatAmount } from '../../cli/src/network.ts';
import { DAILY_CAP, FUNDS } from './account.ts';
import type { Steps } from './progress.ts';
import { CREATION, SETTINGS, SITE_PROJECT, SPIKE_PROJECT } from './projects.ts';
import { BOTH } from './publish.ts';
import { commands, paths, VERCEL_CLI } from './vercel.ts';

/**
 * The plan in words, with the very commands and amounts of a real run. Makes no request and starts no program.
 *
 * @param files - how many files each deployment uploads
 */
export function plan(steps: Steps, files: { spike: number; site: number }): string {
  const vercel = (args: string[], input?: string) => `     vercel ${args.join(' ')}${input ? `   < ${input}` : ''}`;
  const team = steps.team ?? '<team>';
  const [spike, site] = [steps.spike?.id ?? '<spike project>', steps.site?.id ?? '<site project>'];
  const [cap, funds] = [DAILY_CAP, FUNDS].map((amount) => formatAmount(amount, 7));
  const done = (when: unknown) => (when ? ' (already done)' : '');
  const create = (kind: 'spike' | 'site', id: string) => [
    vercel(commands.api(paths.search(CREATION[kind].name))),
    vercel(commands.api(paths.create, 'POST'), JSON.stringify(CREATION[kind])),
    vercel(commands.api(paths.project(id), 'PATCH'), JSON.stringify(SETTINGS[kind])),
  ];
  return [
    `DRY RUN: nothing is sent and nothing is written. Every vercel command is run by npx ${VERCEL_CLI}, with --non-interactive --scope ${team}.`,
    '',
    '1. Check Node, the Vercel sign-in and the team, then ask for one confirmation',
    vercel(commands.whoami()),
    '',
    `2. Measure Vercel's tokens with the project ${SPIKE_PROJECT}${done(steps.measured)}`,
    ...create('spike', spike),
    vercel(commands.addVariable(spike, 'SPIKE_ACCESS_KEY', 'production', 'secret'), 'a key made for this'),
    vercel(commands.deploy(spike, `<copy of ${files.spike} files>`, 'production')),
    vercel(commands.api(paths.domains(spike))),
    '     GET <public address>/api/token-spike, then write docs/token-spike-<date>.json and docs/token-spike.md',
    '     A result is kept: a later run does not measure again without --measure-again',
    '     Re-exchange "yes", or "inconclusive" three times, or a token the contract cannot read: STOP here',
    '',
    `3. Create the project ${SITE_PROJECT}${done(steps.site?.id)}`,
    ...create('site', site),
    '',
    `4. Create the account on Stellar testnet${done(steps.funded)}`,
    `     Fund a fee key and a visitor wallet with friendbot; buy ${funds} test USDC with test XLM`,
    '     YOU: create the owner passkey in the browser, then approve once with it',
    `     Cap ${cap} a day, one recipient, balance ${funds}`,
    '',
    `5. Set the variables${done(steps.variablesSet)}`,
    vercel(commands.addVariable(site, 'EMPTYENV_ACCOUNT_ID', BOTH, 'config'), 'the address of the account'),
    vercel(commands.addVariable(site, 'DEMO_RECIPIENT', BOTH, 'config'), 'the address of the visitor wallet'),
    vercel(commands.addVariable(site, 'FEE_PAYER_SECRET_KEY', BOTH, 'secret'), 'the fee key, never shown'),
    vercel(commands.listVariables(site)),
    '     Stop if DEMO_TOKENS or EMPTYENV_TEST_ISSUER_KEY is there',
    '',
    '6. Deploy production, check it, make one payment',
    vercel(commands.deploy(site, `<copy of ${files.site} files>`, 'production')),
    vercel(commands.api(paths.domains(site))),
    '     GET <site>/, /api/status and /api/environment; POST /api/payment, then /api/payment/send',
    '',
    `7. Deploy one preview and record its refusal${done(steps.refusal)}`,
    vercel(commands.deploy(site, `<copy of ${files.site} files>`, 'preview')),
    vercel(commands.api(paths.bypass(site), 'PATCH'), 'generate a temporary secret'),
    '     POST <preview>/api/attack/preview, which must be refused with 18 WrongEnvironment',
    vercel(commands.api(paths.bypass(site), 'PATCH'), 'revoke that secret'),
    '     Every run starts and ends by looking for such a secret, also after Ctrl+C',
    '',
    '8. Write demo/recorded.json and docs/testnet.md, then deploy production again to show them',
    vercel(commands.deploy(site, `<copy of ${files.site} files>`, 'production')),
    '     Print the live link and the git commands for a pull request. Nothing is committed or pushed.',
  ].join('\n');
}
