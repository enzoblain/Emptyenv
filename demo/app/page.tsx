import { connection } from 'next/server';
import { Demo } from '../components/demo.tsx';
import { ExplorerLink } from '../components/format.tsx';
import { RecordedList } from '../components/recorded-list.tsx';
import { place } from '../lib/server/identity.ts';
import { toProblem } from '../lib/server/problem.ts';
import type { Place, Recorded } from '../lib/types.ts';
import recorded from '../recorded.json' with { type: 'json' };

const REPOSITORY = 'https://github.com/enzoblain/Emptyenv';
/** The transaction that docs/testnet.md lists as the pause with the passkey. */
const PAUSE = 'f75d7ee307b74a00788d69b1c4f7f6e1f4b56f81d7f75b816f0a2828b57679cc';
const RESULTS = recorded as Recorded[];

export default async function Page() {
  // The place is read when the page is asked for, never when it is built.
  await connection();
  let where: Place | undefined;
  let problem: string | undefined;
  try {
    where = place();
  } catch (error) {
    problem = toProblem(error).message;
  }
  return (
    <>
      <a className="skip" href="#main">
        Skip to the demo
      </a>
      <header className="top">
        <div className="column top-row">
          <span className="name">Emptyenv</span>
          <a href={REPOSITORY}>View the source code</a>
        </div>
      </header>
      <main id="main" className="column">
        <Banner place={where} problem={problem} />
        <h1>Pay on Stellar with no key to the money on the server</h1>
        <p className="lead">
          The money sits in a smart account on Stellar testnet. To pay, this server needs an identity token made for one
          exact payment, and the account checks it. The server keeps one small key, which only pays network fees.
        </p>
        <p className="lead">
          In an emergency, the owner pauses every payment with a passkey, as in{' '}
          <ExplorerLink path={`tx/${PAUSE}`} label="this recorded pause" /> of another test account, approved with a virtual passkey in Chrome.
        </p>
        {where && <Demo place={where} recorded={RESULTS} />}
        <section aria-labelledby="recorded">
          <h2 id="recorded">Recorded results</h2>
          <p>
            These transactions were made earlier with this site and are kept in its source code. The public servers of
            testnet forget details after about seven days; the links last until testnet itself is reset.
          </p>
          <RecordedList results={RESULTS} />
        </section>
        <section aria-labelledby="limits">
          <h2 id="limits">What this does not protect</h2>
          <ul className="plain">
            <li>Malicious code in the server can still pay, but only approved addresses and only up to the daily cap.</li>
            <li>A stolen fee key can spend its own XLM. Payments then stop until the server gets a new one.</li>
            <li>A stolen owner’s passkey can withdraw everything: the daily cap does not limit the owner.</li>
            <li>The contract has not been audited. It runs on testnet, with money that has no value.</li>
          </ul>
          <p>
            <a href={`${REPOSITORY}/blob/main/docs/architecture.md`}>Read all the limits</a>
          </p>
        </section>
      </main>
      <footer className="column">
        <p>Built for Stellar Hacks: Full Orbit. Apache License 2.0.</p>
      </footer>
    </>
  );
}

/** Says first who signs the tokens: nobody should have to look for it. */
function Banner({ place, problem }: { place: Place | undefined; problem: string | undefined }) {
  if (problem) {
    return (
      <div className="banner" role="alert">
        <strong>This site is not set up</strong>
        <p>{problem}</p>
      </div>
    );
  }
  switch (place) {
    case 'test':
      return (
        <div className="banner">
          <strong>Test tokens, not from Vercel</strong>
          <p>
            Identity tokens come from a local test issuer that plays Vercel. The payments and refusals are real, on
            Stellar testnet. They show what the contract accepts, not that Vercel issues such tokens.
          </p>
        </div>
      );
    case 'preview':
      return (
        <div className="banner">
          <strong>This is a preview deployment</strong>
          <p>Vercel signs its tokens as “preview”, so the account refuses every payment from here. Only step 4 is shown.</p>
        </div>
      );
    case 'outside-vercel':
      return (
        <div className="banner">
          <strong>No identity tokens here</strong>
          <p>
            This server does not run on Vercel, so it cannot pay. To try the site on your computer, start it with{' '}
            <code>npm run site</code>.
          </p>
        </div>
      );
    default:
      return (
        <div className="banner calm">
          <strong>Stellar testnet</strong>
          <p>The money has no value. Identity tokens are issued by Vercel to this deployment.</p>
        </div>
      );
  }
}
