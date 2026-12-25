'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Attack, AttackResult, EnvironmentList, Place, Problem, ProblemCode, Recorded, Status } from '../lib/types.ts';
import { AccountPanel } from './account.tsx';
import { Action } from './action.tsx';
import { Checks, summary } from './checks.tsx';
import { RecordedList } from './recorded-list.tsx';
import { type Answer, ask } from './request.ts';
import { Variables } from './variables.tsx';

/** Where the browser keeps a payment without a known result, sealed by the server. */
const PENDING = 'emptyenv.payment';
/** After these, the same payment can still be followed. After any other, it is over. */
const STILL_OPEN: ProblemCode[] = ['slow', 'limit', 'setup', 'wrong-place', 'fees', 'funds'];

/** The four steps, with the state of the account above them. */
export function Demo({ place, recorded }: { place: Place; recorded: Recorded[] }) {
  const [status, setStatus] = useState<Status>();
  const [problem, setProblem] = useState<Problem>();
  const [said, setSaid] = useState('');
  const reload = useCallback(async () => {
    const answer = await ask<Status>('/api/status');
    if ('value' in answer) setStatus(answer.value);
    setProblem('problem' in answer ? answer.problem : undefined);
  }, []);
  useEffect(() => void reload(), [reload]);

  const onDone = (sentence: string) => {
    setSaid(sentence);
    void reload();
  };
  const everythingBlocked = status?.attacksBlocked ?? (problem?.code === 'setup' ? problem : undefined);
  const attackBlocked = everythingBlocked ? 'Not possible now. The reason is given above, under “The account now”.' : undefined;
  const amount = status ? `${status.amount} ${status.token}` : 'the test money';
  const attack = { blocked: attackBlocked, onDone };
  return (
    <>
      <AccountPanel status={status} problem={problem} onReload={reload} />
      <p className="unseen" role="status">
        {said}
      </p>
      {place !== 'preview' && (
        <>
          <section aria-labelledby="pay">
            <h2 id="pay">1. Receive a payment</h2>
            <p>
              The account only pays addresses that its owner approved in advance, so it cannot pay one that you type
              here. The owner approved one wallet for the visitors of this demo. Send it money and watch its balance.
            </p>
            <PaymentStep
              amount={amount}
              blocked={attackBlocked ?? status?.blocked?.message}
              recorded={recorded.filter(({ step }) => step === 'pay')}
              onDone={onDone}
            />
          </section>
          <section aria-labelledby="steal">
            <h2 id="steal">2. Be the thief</h2>
            <p>
              A thief got into the server and reads all its environment variables. When an app keeps its account's secret
              key in one of them, whoever reads it can empty the account. Look at what there is to find here, and at what
              the thief can do with it.
            </p>
            <AttackStep name="steal" label="Steal the variables and try to pay" runningLabel="Trying to steal…" place={place} {...attack} />
          </section>
          <section aria-labelledby="replay">
            <h2 id="replay">3. Replay an old token</h2>
            <p>
              Once a payment is made, its token is public on the ledger. The thief copies the latest payment of this site
              and uses its token again.
            </p>
            <AttackStep name="replay" label="Replay the latest payment" runningLabel="Replaying…" place={place} {...attack} />
          </section>
        </>
      )}
      <section aria-labelledby="preview">
        <h2 id="preview">4. Ask from a preview deployment</h2>
        <PreviewStep place={place} recorded={recorded} {...attack} />
      </section>
    </>
  );
}

interface PaymentStepProps {
  amount: string;
  blocked: string | undefined;
  /** Shown when no payment can be made now. */
  recorded: Recorded[];
  onDone: (said: string) => void;
}

function PaymentStep({ amount, blocked, recorded, onDone }: PaymentStepProps) {
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<Answer<AttackResult>>();
  // State changes too late to stop the second click of a double click.
  const busy = useRef(false);
  useEffect(() => setPending(sessionStorage.getItem(PENDING) !== null), []);

  const pay = async () => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    setAnswer(undefined);
    const result = await payOnce();
    busy.current = false;
    setRunning(false);
    setPending(sessionStorage.getItem(PENDING) !== null);
    setAnswer(result);
    // A failure can mean that the account changed: its state is read again.
    onDone('value' in result ? 'The payment was made.' : '');
  };
  const problem = answer && 'problem' in answer ? answer.problem : undefined;
  const closed = !pending && !running && (blocked !== undefined || problem?.code === 'limit' || problem?.code === 'cap');
  return (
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
  );
}

/** Authorizes a payment, or takes the one that is pending, and sends it. */
async function payOnce(): Promise<Answer<AttackResult>> {
  let payment = sessionStorage.getItem(PENDING);
  if (!payment) {
    const started = await ask<{ payment: string }>('/api/payment', { method: 'POST' });
    if ('problem' in started) return started;
    payment = started.value.payment;
    sessionStorage.setItem(PENDING, payment);
  }
  const sent = await ask<AttackResult>('/api/payment/send', { method: 'POST', body: payment });
  if ('value' in sent || !STILL_OPEN.includes(sent.problem.code)) sessionStorage.removeItem(PENDING);
  return sent;
}

interface AttackStepProps {
  name: Attack;
  label: string;
  runningLabel: string;
  place: Place;
  blocked: string | undefined;
  onDone: (said: string) => void;
}

function AttackStep({ name, label, runningLabel, place, blocked, onDone }: AttackStepProps) {
  const [running, setRunning] = useState(false);
  const [answer, setAnswer] = useState<Answer<AttackResult>>();
  const [found, setFound] = useState<Answer<EnvironmentList>>();
  const busy = useRef(false);

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    setAnswer(undefined);
    // Its answer comes first: the attempts take longer.
    if (name === 'steal') void ask<EnvironmentList>('/api/environment').then(setFound);
    const result = await ask<AttackResult>(`/api/attack/${name}`, { method: 'POST' });
    busy.current = false;
    setRunning(false);
    setAnswer(result);
    onDone('value' in result ? summary(result.value) : '');
  };
  return (
    <Action
      label={answer ? 'Try again' : label}
      runningLabel={runningLabel}
      running={running}
      blocked={blocked}
      problem={answer && 'problem' in answer ? answer.problem : undefined}
      onRun={run}
    >
      {/* The variables come first and do not move when the attempts arrive below them. */}
      {name === 'steal' && answer && 'value' in answer && (
        <p>
          {summary(answer.value)} <a href="#attempts">Go to the attempts</a>
        </p>
      )}
      {found && 'value' in found && <Variables list={found.value} place={place} />}
      {found && 'problem' in found && <p className="notice problem">The variables could not be listed. {found.problem.message}</p>}
      {answer && 'value' in answer && (
        <>
          {name === 'steal' && <h3 id="attempts">What the thief tries</h3>}
          <Checks result={answer.value} />
        </>
      )}
    </Action>
  );
}

function PreviewStep({ place, recorded, ...attack }: { place: Place; recorded: Recorded[] } & Pick<AttackStepProps, 'blocked' | 'onDone'>) {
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
