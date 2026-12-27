import { AttackStep, type AttackProps } from './attack-step.tsx';

/** Step 3: the token of a payment, used again. */
export function ReplayStep(attack: AttackProps) {
  return (
    <section aria-labelledby="replay">
      <h2 id="replay">3. Replay an old token</h2>
      <p>
        Once a payment is made, its token is public on the ledger. The thief copies the latest payment of this site
        and uses its token again.
      </p>
      <AttackStep name="replay" label="Replay the latest payment" runningLabel="Replaying…" {...attack} />
    </section>
  );
}
