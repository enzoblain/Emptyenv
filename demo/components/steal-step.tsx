import { AttackStep, type AttackProps } from './attack-step.tsx';

/** Step 2: what a thief finds on the server, and tries with it. */
export function StealStep(attack: AttackProps) {
  return (
    <section aria-labelledby="steal">
      <h2 id="steal">2. Be the thief</h2>
      <p>
        A thief got into the server and reads all its environment variables. When an app keeps its account's secret
        key in one of them, whoever reads it can empty the account. Look at what there is to find here, and at what
        the thief can do with it.
      </p>
      <AttackStep name="steal" label="Steal the variables and try to pay" runningLabel="Trying to steal…" {...attack} />
    </section>
  );
}
