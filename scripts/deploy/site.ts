/** Checks of the deployed site, from outside, as a visitor and on the ledger. */
import { rpc, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { refusalCode } from 'emptyenv';
import { contractLink } from '../../cli/src/explorer.ts';
import { CliError } from '../../cli/src/failure.ts';
import { formatAmount, type Network } from '../../cli/src/network.ts';
import type { AttackResult, EnvironmentList, Problem, Status } from '../../demo/lib/types.ts';
import { refusal } from '../../cli/shared/ledger.ts';
import { patiently } from '../../cli/shared/patiently.ts';
import type { Progress, Recorded } from './progress.ts';

export const WRONG_ENVIRONMENT = 18;
/** Shown by the page only if its tokens come from Vercel, on a production deployment. */
const LIVE_SENTENCE = 'Identity tokens are issued by Vercel to this deployment.';
/** Never set on Vercel: they belong to the local test issuer. */
export const FORBIDDEN = ['DEMO_TOKENS', 'EMPTYENV_TEST_ISSUER_KEY'];
const REQUEST_MS = 75_000;
const ATTEMPTS = 6;
const PAUSE_MS = 10_000;

export interface SiteTools {
  network: Network;
  fetch: typeof fetch;
  say: (line: string) => void;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

/**
 * Calls the site and waits while it is starting or testnet is slow. Every
 * request here is safe to repeat.
 *
 * @param stop - says which problems no repetition solves
 * @returns the answer, or the problem that `stop` chose
 */
async function call<T>(
  { fetch, say }: Pick<SiteTools, 'fetch' | 'say'>,
  url: string,
  init: RequestInit = {},
  stop: (problem: Problem) => boolean = () => false,
): Promise<T | { problem: Problem }> {
  let last = 'no answer';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (attempt > 1) await pause();
    try {
      const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_MS) });
      const answer = (await response.json().catch(() => undefined)) as (T & { problem?: Problem }) | undefined;
      if (answer?.problem) {
        if (stop(answer.problem)) return { problem: answer.problem };
        last = answer.problem.message;
      } else if (response.ok && answer) return answer;
      else last = `HTTP ${response.status}`;
    } catch {
      last = 'no answer in time';
    }
    say(`... the site is not ready: ${last}`);
  }
  throw new CliError(`${new URL(url).pathname} of the site did not work. Last answer: ${last}. Run the command again.`);
}

/** True if Vercel's protection answered instead of the deployment. */
export const asksForSignIn = ({ status }: Response): boolean => [301, 302, 303, 307, 308, 401, 403].includes(status);

export const notPublic = (url: string): string =>
  `${url} is not public: Vercel asks for a sign-in. In the project's Settings, Deployment Protection, choose "Standard Protection", which leaves the production address public. Then run the command again.`;

/**
 * Checks that the public page is the right one: Vercel's tokens, the right
 * account, recipient and issuer, no test setting.
 *
 * @param shows - text that the page must contain too
 * @throws {CliError} naming what is wrong
 */
export async function checkSite(
  tools: SiteTools,
  url: string,
  expected: { account: string; recipient: string; issuer: string },
  shows: string[] = [],
): Promise<void> {
  let missing: string | undefined;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (attempt > 1) await pause();
    const response = await tools.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(REQUEST_MS) }).catch(() => undefined);
    if (response && asksForSignIn(response)) throw new CliError(notPublic(url));
    const page = response?.ok ? await response.text() : '';
    missing = [LIVE_SENTENCE, ...shows].find((text) => !page.includes(text));
    if (missing === undefined) break;
  }
  if (missing !== undefined) throw new CliError(`${url} does not show: ${missing}`);

  const status = (await call<Status>(tools, `${url}/api/status`)) as Status;
  for (const name of ['account', 'recipient', 'issuer'] as const) {
    if (status[name] !== expected[name]) throw new CliError(`The site states another ${name}: ${status[name]} instead of ${expected[name]}.`);
  }
  const blocked = status.blocked ?? status.attacksBlocked;
  if (blocked) throw new CliError(`The site cannot work now: ${blocked.message}`);

  const { own, others } = (await call<EnvironmentList>(tools, `${url}/api/environment`)) as EnvironmentList;
  const names = [...own.map(({ name }) => name), ...others];
  const forbidden = FORBIDDEN.filter((name) => names.includes(name));
  if (forbidden.length > 0) throw new CliError(`Remove ${forbidden.join(' and ')} from the Vercel project: test settings must not be deployed.`);
}

/**
 * Makes one payment on the live site, and never a second one: the authorized
 * payment is saved before it is sent, and works only once.
 */
export async function payOnce(tools: SiteTools, progress: Progress, url: string, account: string): Promise<Recorded> {
  const { steps } = progress;
  for (;;) {
    if (!steps.sealed) {
      const answer = await call<{ payment: string }>(tools, `${url}/api/payment`, { method: 'POST' }, ({ code }) =>
        ['cap', 'fees', 'funds', 'paused', 'refused', 'setup'].includes(code),
      );
      if ('problem' in answer) throw new CliError(`The site did not authorize the payment: ${answer.problem.message}`);
      progress.save({ sealed: answer.payment });
    }
    const answer = await call<AttackResult>(tools, `${url}/api/payment/send`, { method: 'POST', body: steps.sealed! }, ({ code }) =>
      ['expired', 'unclear', 'refused', 'setup', 'fees', 'funds', 'cap'].includes(code),
    );
    if ('problem' in answer) {
      // Expired without being used: nothing was paid, so another one may be made.
      if (answer.problem.code === 'expired') {
        progress.save({ sealed: undefined });
        continue;
      }
      throw new CliError(notPaid(answer.problem, progress.file, account));
    }
    const evidence = answer.checks[0]?.evidence;
    if (typeof evidence !== 'object') throw new CliError('The site did not name the transaction of the payment. Run the command again.');
    const payment = await checkPayment(tools, evidence.transaction, account);
    progress.save({ payment, sealed: undefined });
    return payment;
  }
}

/** Says what is known of a payment that the site did not make, and how to go on. */
function notPaid({ code, message }: Problem, file: string, account: string): string {
  if (code === 'cap' || code === 'refused') {
    return `The account refused the payment, so it was not made: ${message}\nRun the command again once the reason is gone.`;
  }
  if (code !== 'unclear') {
    return `The payment has no known result: ${message}\nSolve this, then run the command again: it follows the same payment.`;
  }
  return `The payment has no known result: ${message}
To go on, wait ten minutes, so that it can no longer be made. Then look for it among the payments of ${contractLink(account)}.
- If it is not there: in ${file}, delete the field "sealed" and its value, then run the command again. It makes a new payment.
- If it is there: in the same file, replace the field "sealed" and its value by "payment": {"transaction": "<hash>", "ledger": <number>, "at": "<UTC time, like 2026-01-31T12:00:00Z>", "amount": "<amount, like 1>"}, then run the command again. It does not pay again, unless that payment is more than 20 hours old: the preview needs a recent one.
Change nothing else, and never delete the folder: it holds the keys.`;
}

/** Reads a successful payment back from the ledger, without trusting the site. */
export function checkPayment(tools: SiteTools, transaction: string, account: string): Promise<Recorded> {
  return fromLedger(tools, transaction, account, (found) => found.status === rpc.Api.GetTransactionStatus.SUCCESS, 'a payment that succeeded');
}

/** Reads the refusal of a preview's token back from the ledger, reason included. */
export function checkRefusal(tools: SiteTools, transaction: string, account: string): Promise<Recorded> {
  return fromLedger(
    tools,
    transaction,
    account,
    (found) =>
      found.status === rpc.Api.GetTransactionStatus.FAILED && refusalCode(found.diagnosticEventsXdr, account) === WRONG_ENVIRONMENT,
    `a payment ${refusal(WRONG_ENVIRONMENT)}`,
  );
}

/**
 * Asks a preview deployment to pay.
 *
 * @param headers - opens the protected deployment
 * @returns the refused transaction
 * @throws {CliError} if the account did anything but refuse the environment
 */
export async function payFromPreview(tools: SiteTools, url: string, headers: Record<string, string>): Promise<string> {
  const answer = await call<AttackResult>(tools, `${url}/api/attack/preview`, { method: 'POST', headers }, ({ code }) =>
    ['setup', 'wrong-place', 'nothing-to-replay', 'fees', 'funds', 'paused'].includes(code),
  );
  if ('problem' in answer) throw new CliError(`The preview could not try to pay: ${answer.problem.message}`);
  const check = answer.checks[0];
  if (check?.actual !== refusal(WRONG_ENVIRONMENT) || typeof check.evidence !== 'object') {
    throw new CliError(`The payment of the preview was not refused as expected, but: ${check?.actual ?? 'no result'}. Do not publish the site before this is understood.`);
  }
  return check.evidence.transaction;
}

async function fromLedger(
  { network: { server }, say }: SiteTools,
  transaction: string,
  account: string,
  matches: (found: rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse) => boolean,
  what: string,
): Promise<Recorded> {
  const found = await patiently(
    'read the transaction from the ledger',
    async () => {
      const answer = await server.getTransaction(transaction);
      if (answer.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new Error('it is not visible yet');
      return answer;
    },
    say,
  );
  const transfer = transferOf(found.envelopeXdr);
  if (!matches(found) || transfer?.from !== account) {
    throw new CliError(`Transaction ${transaction} is not ${what} from ${account}.`);
  }
  return {
    transaction,
    ledger: found.ledger,
    at: new Date(Number(found.createdAt) * 1000).toISOString().replace('.000', ''),
    amount: formatAmount(transfer.amount, 7),
  };
}

/** What a transaction asks to move, if it is a token transfer. */
function transferOf(envelope: xdr.TransactionEnvelope): { from: string; amount: bigint } | undefined {
  if (envelope.type !== 'envelopeTypeTx') return undefined;
  const body = envelope.value.tx.operations[0]?.body;
  if (body?.type !== 'invokeHostFunction' || body.value.hostFunction.type !== 'hostFunctionTypeInvokeContract') return undefined;
  const { functionName, args } = body.value.hostFunction.value;
  if (functionName.toString() !== 'transfer' || args.length !== 3) return undefined;
  return { from: String(scValToNative(args[0]!)), amount: scValToNative(args[2]!) as bigint };
}
