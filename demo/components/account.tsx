import type { ReactNode } from 'react';
import type { Problem, Status } from '../lib/types.ts';
import { ExplorerLink } from './format.tsx';

const LABELS = ['Money in the account', 'Paid today', 'Visitor wallet', 'Fee key on the server', 'Trusted token issuer'];

/** The account as the ledger shows it now. Keeps its shape while it loads. */
export function AccountPanel({
  status,
  problem,
  onReload,
}: {
  status: Status | undefined;
  problem: Problem | undefined;
  onReload: () => void;
}) {
  const values: ReactNode[] = status
    ? [
        <>
          {status.accountBalance} {status.token}
          <ExplorerLink path={`contract/${status.account}`} label="View the account" />
        </>,
        <>
          {status.paidToday} of {status.dailyCap} {status.token} at most
        </>,
        <>
          {status.recipientBalance} {status.token}
          <ExplorerLink path={`account/${status.recipient}`} label="View the wallet" />
        </>,
        <>
          {Number(status.feeBalance).toFixed(2)} XLM, for network fees only
          <ExplorerLink path={`account/${status.feeKey}`} label="View the fee account" />
        </>,
        status.issuer,
      ]
    : [];
  return (
    <section className="panel" aria-labelledby="account" aria-busy={!status && !problem}>
      <h2 id="account">The account now</h2>
      {problem && !status ? (
        <div className="notice problem" role="alert">
          <p>The account could not be read. {problem.message}</p>
          {problem.code !== 'setup' && (
            <button type="button" className="quiet" onClick={onReload}>
              Reload the account
            </button>
          )}
        </div>
      ) : (
        <dl className="facts">
          {LABELS.map((label, index) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{values[index] ?? <span className="skeleton">Loading</span>}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* A used-up cap only stops step 1, which says so itself. */}
      {status?.blocked && status.blocked.code !== 'cap' && (
        <p className="notice problem" role="alert">
          {status.blocked.message}
        </p>
      )}
      {problem && status && (
        <p className="secondary" role="status">
          These numbers may be out of date: testnet did not answer the last time.{' '}
          <button type="button" className="quiet" onClick={onReload}>
            Reload the account
          </button>
        </p>
      )}
    </section>
  );
}
