/** Writes what was measured into the repository. Running it twice changes nothing more. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REFUSALS } from 'emptyenv';
import { CliError } from '../../cli/src/failure.ts';
import type { Recorded as Shown } from '../../demo/lib/types.ts';
import { refusal } from '../demo/ledger.ts';
import type { Recorded } from './progress.ts';
import { publishable, type SpikeReport } from './report.ts';
import { WRONG_ENVIRONMENT } from './site.ts';

const EXPLORER = 'https://stellar.expert/explorer/testnet';
const SPIKE_DOC = 'docs/token-spike.md';
const LEDGER_DOC = 'docs/testnet.md';
const RECORDED = 'demo/recorded.json';

/** Files that {@link recordSite} writes. */
export const SITE_EVIDENCE = [RECORDED, LEDGER_DOC];

/**
 * Keeps the facts of one spike run in a dated file, and links it from the
 * spike's page.
 *
 * @returns the files written
 */
export function recordSpike(root: string, report: SpikeReport, team: string, day: string, conclusion: string): string[] {
  const facts = `docs/token-spike-${day}.json`;
  writeFileSync(join(root, facts), publishable(report, team));
  const { lengthBytes, lifetimeSeconds } = report.platformToA;
  replaceBlock(
    join(root, SPIKE_DOC),
    'live-result',
    `- **Live result, ${day}:** custom audience \`${report.customAudience}\`, re-exchange \`${report.reexchange}\`, token of ${lengthBytes ?? 'unknown'} bytes that lives ${lifetimeSeconds ?? 'unknown'} seconds. ${conclusion} All facts: [${facts.slice(5)}](${facts.slice(5)}).`,
  );
  return [facts, SPIKE_DOC];
}

/** Records the payment and the refusal of the live site, for its page and for the docs. */
export function recordSite(root: string, live: { url: string; account: string; payment: Recorded; refusal: Recorded }): void {
  const file = join(root, RECORDED);
  const because = REFUSALS[WRONG_ENVIRONMENT]!.message;
  const results: Record<string, Partial<Shown>> = {
    pay: { result: 'accepted', transaction: live.payment.transaction, at: live.payment.at },
    preview: { result: refusal(WRONG_ENVIRONMENT), because, transaction: live.refusal.transaction, at: live.refusal.at },
  };
  const recorded = (JSON.parse(readFileSync(file, 'utf8')) as Shown[]).map((entry) =>
    results[entry.step] ? { ...entry, ...results[entry.step], tokens: 'Vercel' } : entry,
  );
  writeFileSync(file, `${JSON.stringify(recorded, null, 2)}\n`);

  const row = (what: string, result: string, { transaction, ledger, at }: Recorded) =>
    `| ${what} | [${result}](${EXPLORER}/tx/${transaction}) | ${ledger}, ${at.slice(0, 10)} ${at.slice(11, 19)} |`;
  replaceBlock(
    join(root, LEDGER_DOC),
    'live-site',
    `Made by \`npm run deploy\` on ${live.url}. **Tokens come from Vercel.** Each result was read back from the ledger, refusal code included.

- Account: [\`${live.account}\`](${EXPLORER}/contract/${live.account})

| What | Result | Ledger, date and time (UTC) |
|---|---|---|
${row('The production deployment pays 1', 'paid', live.payment)}
${row('A preview deployment asks for a payment', `refused, ${WRONG_ENVIRONMENT} \`${REFUSALS[WRONG_ENVIRONMENT]!.name}\``, live.refusal)}`,
  );
}

function replaceBlock(file: string, name: string, content: string): void {
  const text = readFileSync(file, 'utf8');
  const [open, close] = [`<!-- ${name} -->`, `<!-- /${name} -->`];
  const [start, end] = [text.indexOf(open), text.indexOf(close)];
  if (start < 0 || end < start) throw new CliError(`${file} lost its ${open} ... ${close} marks. Restore them, then run the command again.`);
  writeFileSync(file, `${text.slice(0, start + open.length)}\n${content}\n${text.slice(end)}`);
}
