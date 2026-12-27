import type { Recorded } from '../lib/types.ts';
import { ExplorerLink, sentence, utc } from './format.tsx';

/** Results kept in the repository, each with its date and who signs the tokens of the site that made it. */
export function RecordedList({ results }: { results: Recorded[] }) {
  return (
    <ul className="results">
      {results.map(({ title, result, because, transaction, at, tokens }) => (
        <li key={transaction}>
          <h3>{title}</h3>
          <dl>
            <dt>Result</dt>
            <dd>
              {sentence(result)}
              {because && <span className="because">{because}</span>}
            </dd>
            <dt>Recorded</dt>
            <dd>
              {utc(at)}, on a site that gets its tokens from {tokens === 'Vercel' ? 'Vercel' : 'the local test issuer'}
            </dd>
            <dt>Proof</dt>
            <dd>
              <ExplorerLink path={`tx/${transaction}`} label="View the transaction" about={title} />
            </dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}
