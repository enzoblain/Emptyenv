import type { AttackResult, Check } from '../lib/types.ts';
import { ExplorerLink, sentence, utc } from './format.tsx';

/** What was tried just now: expected, actual, reason and proof. */
export function Checks({ result: { checks, note, attacked } }: { result: AttackResult }) {
  return (
    <>
      {attacked && (
        <p>
          The copied payment was made on {utc(attacked.at)}.{' '}
          <ExplorerLink path={`tx/${attacked.transaction}`} label="View the copied payment" />
        </p>
      )}
      {note && <p>{note}</p>}
      <ul className="results">
        {checks.map((check) => (
          <li key={check.title}>
            <h3>{check.title}</h3>
            <Verdict check={check} />
            <dl>
              <dt>Expected</dt>
              <dd>{sentence(check.expected)}</dd>
              <dt>Actual</dt>
              <dd>
                {sentence(check.actual)}
                {check.because && <span className="because">{check.because}</span>}
              </dd>
              <dt>Proof</dt>
              <dd>
                {check.evidence === 'simulation' ? (
                  'Simulation: testnet ran the contract, nothing was sent'
                ) : (
                  <ExplorerLink
                    path={`tx/${check.evidence.transaction}`}
                    label={check.actual === 'accepted' ? 'View the transaction' : 'View the failed transaction'}
                    about={check.title}
                  />
                )}
              </dd>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function Verdict({ check: { expected, actual } }: { check: Check }) {
  if (expected !== actual) return <p className="verdict wrong">Not as expected</p>;
  return <p className="verdict right">{actual === 'accepted' ? 'Accepted, as expected' : 'Refused, as expected'}</p>;
}

/** One sentence for screen readers, once the results are there. */
export function summary({ checks }: AttackResult): string {
  const right = checks.filter(({ expected, actual }) => expected === actual).length;
  return `Done: ${right} of ${checks.length} results are as expected.`;
}
