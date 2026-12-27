'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Place, Problem, Recorded, Status } from '../lib/types.ts';
import { AccountPanel } from './account.tsx';
import { PaymentStep } from './payment-step.tsx';
import { PreviewStep } from './preview-step.tsx';
import { ReplayStep } from './replay-step.tsx';
import { ask } from './request.ts';
import { StealStep } from './steal-step.tsx';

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
          <PaymentStep
            amount={amount}
            blocked={attackBlocked ?? status?.blocked?.message}
            recorded={recorded.filter(({ step }) => step === 'pay')}
            onDone={onDone}
          />
          <StealStep place={place} {...attack} />
          <ReplayStep place={place} {...attack} />
        </>
      )}
      <PreviewStep place={place} recorded={recorded} {...attack} />
    </>
  );
}
