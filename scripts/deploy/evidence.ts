/** Writes what was measured into the repository. Running it twice changes nothing more. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REFUSALS } from 'emptyenv';
import { contractLink, transactionLink } from '../../cli/src/explorer.ts';
import { CliError } from '../../cli/src/failure.ts';
import type { Recorded as Shown } from '../../demo/lib/types.ts';
import { refusal } from '../../cli/shared/ledger.ts';
import type { Recorded } from './progress.ts';
import { type Measured, mismatches, publishable, stopReason, type SpikeReport } from './report.ts';
import { WRONG_ENVIRONMENT } from './site.ts';

const SPIKE_DOC = 'docs/token-spike.md';
const LEDGER_DOC = 'docs/testnet.md';
const RECORDED = 'demo/recorded.json';

/** Files that {@link recordSite} writes. */
export const SITE_EVIDENCE = [RECORDED, LEDGER_DOC];

/** Results of the spike already in the repository, oldest first. */
export function recordedSpikes(root: string): Measured[] {
  return readdirSync(join(root, 'docs'))
    .filter((name) => /^token-spike-.*\.json$/.test(name))
    .sort()
    .map((file) => ({ file, report: JSON.parse(readFileSync(join(root, 'docs', file), 'utf8')) as SpikeReport }));
}

/**
 * Keeps each result of the spike in its own file, and lists all of them in the
 * spike's page. A file that exists is never written again.
 *
 * @returns the files that hold the evidence
 */
export function recordSpikes(root: string, history: Measured[], team: string): string[] {
  for (const { file, report } of history) {
    const path = join(root, 'docs', file);
    if (!existsSync(path)) writeFileSync(path, publishable(report, team));
  }
  const lines = history.map(({ file, report }) => {
    const { lengthBytes, lifetimeSeconds } = report.platformToA;
    const readable = mismatches(report).length === 0 ? 'the contract can read it' : 'the contract cannot read it as it is';
    return `- **Live result, ${file.slice(12, 22)}:** custom audience \`${report.customAudience}\`, re-exchange \`${report.reexchange}\`, token of ${lengthBytes ?? 'unknown'} bytes that lives ${lifetimeSeconds ?? 'unknown'} seconds; ${readable}. All facts: [${file}](${file}).`;
  });
  const choice = stopReason(history)
    ? history.some(({ report }) => report.reexchange === 'yes') || history.at(-1)?.report.reexchange !== 'no'
      ? 'By the switch rule, OIDC is out: use Vercel KMS.'
      : 'OIDC is safe, but the contract must change first.'
    : 'OIDC is kept.';
  replaceBlock(join(root, SPIKE_DOC), 'live-result', [...lines, `- **Conclusion:** ${choice}`].join('\n'));
  return [...history.map(({ file }) => `docs/${file}`), SPIKE_DOC];
}

/** Records the payment and the refusal of the live site, for its page and for the docs. */
export function recordSite(root: string, live: { url: string; account: string; token: string; payment: Recorded; refusal: Recorded }): void {
  const file = join(root, RECORDED);
  const because = REFUSALS[WRONG_ENVIRONMENT]!.message;
  const results: Record<string, Partial<Shown>> = {
    pay: { title: `The server pays ${live.payment.amount} ${live.token}`, result: 'accepted', transaction: live.payment.transaction, at: live.payment.at },
    preview: {
      title: `A new payment of ${live.refusal.amount} ${live.token}, asked by a preview deployment`,
      result: refusal(WRONG_ENVIRONMENT),
      because,
      transaction: live.refusal.transaction,
      at: live.refusal.at,
    },
  };
  const recorded = (JSON.parse(readFileSync(file, 'utf8')) as Shown[]).map((entry) =>
    results[entry.step] ? { ...entry, ...results[entry.step], tokens: 'Vercel' } : entry,
  );
  writeFileSync(file, `${JSON.stringify(recorded, null, 2)}\n`);

  const row = (what: string, result: string, { transaction, ledger, at }: Recorded) =>
    `| ${what} | [${result}](${transactionLink(transaction)}) | ${ledger}, ${at.slice(0, 10)} ${at.slice(11, 19)} |`;
  replaceBlock(
    join(root, LEDGER_DOC),
    'live-site',
    `Made by \`npm run deploy\` on ${live.url}. **Tokens come from Vercel.** Each result was read back from the ledger, refusal code included.

- Account: [\`${live.account}\`](${contractLink(live.account)})

| What | Result | Ledger, date and time (UTC) |
|---|---|---|
${row(`The production deployment pays ${live.payment.amount} ${live.token}`, 'paid', live.payment)}
${row(`A preview deployment asks for a new payment of ${live.refusal.amount} ${live.token}`, `refused, ${WRONG_ENVIRONMENT} \`${REFUSALS[WRONG_ENVIRONMENT]!.name}\``, live.refusal)}`,
  );
}

function replaceBlock(file: string, name: string, content: string): void {
  const text = readFileSync(file, 'utf8');
  const [open, close] = [`<!-- ${name} -->`, `<!-- /${name} -->`];
  const [start, end] = [text.indexOf(open), text.indexOf(close)];
  if (start < 0 || end < start) throw new CliError(`${file} lost its ${open} ... ${close} marks. Restore them, then run the command again.`);
  writeFileSync(file, `${text.slice(0, start + open.length)}\n${content}\n${text.slice(end)}`);
}
