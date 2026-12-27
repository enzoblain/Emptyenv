import { useEffect, useRef, useState } from 'react';
import type { AttackResult, ProblemCode } from '../lib/types.ts';
import { type Answer, ask } from './request.ts';

/** Where the browser keeps a payment without a known result, sealed by the server. */
const PENDING = 'emptyenv.payment';
/** After these, the same payment can still be followed. After any other, it is over. */
const STILL_OPEN: ProblemCode[] = ['slow', 'limit', 'setup', 'wrong-place', 'fees', 'funds'];

/**
 * The visitor's payment: started once, kept until its result is known, and
 * followed after a reload.
 *
 * @param onDone - receives what to say once an attempt ended
 */
export function usePayment(onDone: (said: string) => void) {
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
  return { running, pending, answer, pay };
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
