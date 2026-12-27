import { useRef, useState } from 'react';
import type { Attack, AttackResult, EnvironmentList, Place } from '../lib/types.ts';
import { Action } from './action.tsx';
import { Checks, summary } from './checks.tsx';
import { type Answer, ask } from './request.ts';
import { Variables } from './variables.tsx';

interface AttackStepProps {
  name: Attack;
  label: string;
  runningLabel: string;
  place: Place;
  blocked: string | undefined;
  onDone: (said: string) => void;
}

/** What the page tells every attack. */
export type AttackProps = Pick<AttackStepProps, 'place' | 'blocked' | 'onDone'>;

/** The button of an attack, and what the account answered. */
export function AttackStep({ name, label, runningLabel, place, blocked, onDone }: AttackStepProps) {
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
