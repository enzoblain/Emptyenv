import type { Recorded } from '../lib/types.ts';
import { Action } from './action.tsx';
import { Checks } from './checks.tsx';
import { RecordedList } from './recorded-list.tsx';
import { usePayment } from './use-payment.ts';

interface PaymentStepProps {
  amount: string;
  blocked: string | undefined;
  /** Shown when no payment can be made now. */
  recorded: Recorded[];
  onDone: (said: string) => void;
}

/** Step 1: the visitor watches the account pay. */
export function PaymentStep({ amount, blocked, recorded, onDone }: PaymentStepProps) {
  const { running, pending, answer, pay } = usePayment(onDone);
  const problem = answer && 'problem' in answer ? answer.problem : undefined;
  const closed = !pending && !running && (blocked !== undefined || problem?.code === 'limit' || problem?.code === 'cap');
  return (
    <section aria-labelledby="pay">
      <h2 id="pay">1. Receive a payment</h2>
      <p>
        The account only pays addresses that its owner approved in advance, so it cannot pay one that you type
        here. The owner approved one wallet for the visitors of this demo. Send it money and watch its balance.
      </p>
      <Action
        label={pending ? 'Check the pending payment' : `Send ${amount} to the visitor wallet`}
        runningLabel={pending ? 'Checking…' : 'Paying…'}
        running={running}
        // A payment already authorized can always be followed.
        blocked={pending ? undefined : blocked}
        problem={problem}
        onRun={pay}
      >
        {pending && !running && (
          <p className="secondary">The result of your last payment is not known yet. Checking it never pays twice.</p>
        )}
        {answer && 'value' in answer && <Checks result={answer.value} />}
        {closed && recorded.length > 0 && (
          <>
            <p>This is what it does when it is open:</p>
            <RecordedList results={recorded} />
          </>
        )}
      </Action>
    </section>
  );
}
