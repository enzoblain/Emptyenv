import type { Recorded } from '../lib/types.ts';
import { AttackStep, type AttackProps } from './attack-step.tsx';
import { RecordedList } from './recorded-list.tsx';

type PreviewProps = { recorded: Recorded[] } & AttackProps;

/** Step 4: a payment asked with the identity of a preview deployment. */
export function PreviewStep(props: PreviewProps) {
  return (
    <section aria-labelledby="preview">
      <h2 id="preview">4. Ask from a preview deployment</h2>
      <Preview {...props} />
    </section>
  );
}

/** An attack where one is possible, and the recorded result elsewhere. */
function Preview({ place, recorded, ...attack }: PreviewProps) {
  const why = 'Anyone who can push a branch gets a preview deployment, with the same code and often the same variables. The account only accepts tokens of the production deployment.';
  if (place === 'test' || place === 'preview') {
    return (
      <>
        <p>
          {why}{' '}
          {place === 'test'
            ? 'Here the test issuer signs two tokens for one payment, which differ only by the name of the environment.'
            : 'This deployment asks Vercel for a real preview token and sends the payment.'}
        </p>
        <AttackStep name="preview" label="Pay from a preview deployment" runningLabel="Paying from preview…" place={place} {...attack} />
      </>
    );
  }
  const results = recorded.filter(({ step }) => step === 'preview');
  const real = results.filter(({ tokens }) => tokens === 'Vercel');
  return (
    <>
      <p>
        {why} You cannot open a preview of this site: Vercel asks for a sign-in.{' '}
        {real.length > 0
          ? 'So we made the payment from a real one and kept the refused transaction.'
          : 'No call from a real preview has been recorded yet. This one used a token from the local test issuer.'}
      </p>
      <RecordedList results={real.length > 0 ? real : results} />
    </>
  );
}
