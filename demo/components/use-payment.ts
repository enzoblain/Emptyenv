import { useEffect, useRef, useState } from 'react';
import type { AttackResult, Problem, ProblemCode } from '../lib/types.ts';
import { type Answer, ask } from './request.ts';

/** Where the browser keeps a payment without a known result, sealed by the server. */
const PENDING = 'emptyenv.payment';
/** After these, the same payment can still be followed. After any other, it is over. */
const STILL_OPEN: ProblemCode[] = ['slow', 'limit', 'setup', 'wrong-place', 'fees', 'funds'];
const NOT_KEPT: Problem = {
  code: 'setup',
  message:
    'Nothing was sent. This browser does not let the site keep the payment until its result is known. Allow this site to store data, then try again.',
};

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
  useEffect(() => setPending(kept() !== undefined), []);

  const pay = async () => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    setAnswer(undefined);
    const result = await payOnce();
    busy.current = false;
    setRunning(false);
    setPending(kept() !== undefined);
    setAnswer(result);
    // A failure can mean that the account changed: its state is read again.
    onDone('value' in result ? 'The payment was made.' : '');
  };
  return { running, pending, answer, pay };
}

/** Authorizes a payment, or takes the one that is pending, and sends it. */
async function payOnce(): Promise<Answer<AttackResult>> {
  let payment = kept();
  if (!payment) {
    const started = await ask<{ payment: string }>('/api/payment', { method: 'POST' });
    if ('problem' in started) return started;
    payment = started.value.payment;
    // Without it, a lost answer could not be followed: the visitor might pay twice.
    if (!keep(payment)) return { problem: NOT_KEPT };
  }
  const sent = await ask<AttackResult>('/api/payment/send', { method: 'POST', body: payment });
  if ('value' in sent || !STILL_OPEN.includes(sent.problem.code)) forget();
  return sent;
}

/** The payment without a known result, if there is one and the browser lets the page read it. */
function kept(): string | undefined {
  try {
    return sessionStorage.getItem(PENDING) ?? undefined;
  } catch {
    return undefined;
  }
}

/** @returns false if the browser refuses */
function keep(payment: string): boolean {
  try {
    sessionStorage.setItem(PENDING, payment);
    return true;
  } catch {
    return false;
  }
}

function forget(): void {
  try {
    sessionStorage.removeItem(PENDING);
  } catch {
    // Kept by mistake, it is harmless: a payment works once.
  }
}
