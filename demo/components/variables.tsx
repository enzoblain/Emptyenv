import type { EnvironmentList, Place } from '../lib/types.ts';

/** Every environment variable of the server, and what each is worth to a thief. */
export function Variables({ list: { own, others }, place }: { list: EnvironmentList; place: Place }) {
  return (
    <>
      <h3>What the thief finds</h3>
      <ul className="results">
        {own.map(({ name, value, secret, can, cannot }) => (
          <li key={name}>
            <h4>
              <code>{name}</code>
            </h4>
            <dl>
              <dt>Value</dt>
              <dd>
                {value.startsWith('(') ? value : <code>{value}</code>}
                {secret && <span className="because">Hidden because this page is public. The thief reads it whole.</span>}
              </dd>
              <dt>Can</dt>
              <dd>{can}</dd>
              <dt>Cannot</dt>
              <dd>{cannot}</dd>
            </dl>
          </li>
        ))}
        <li>
          <h4>Not a variable: the identity token of a running function</h4>
          <dl>
            <dt>Value</dt>
            <dd>Never shown</dd>
            <dt>Can</dt>
            <dd>
              Until it expires, ask for payment tokens and pay: only the approved wallet, and only up to the daily cap.
              {place === 'test' && ' Here, the test issuer plays that part.'}
            </dd>
            <dt>Cannot</dt>
            <dd>Pay anyone else, go over the cap or change a rule.</dd>
          </dl>
        </li>
      </ul>
      {others.length > 0 && (
        <details>
          <summary>Show the {others.length} other variables, set by the system or the host</summary>
          <p>Only their names are shown. This application uses none of them to pay, and the account accepts none as proof.</p>
          <ul className="names">
            {others.map((name) => (
              <li key={name}>
                <code>{name}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
