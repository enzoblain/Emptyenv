'use client';

import { type ReactNode, useEffect, useId, useState } from 'react';
import type { Problem } from '../lib/types.ts';

const LONG_MS = 20_000;

/**
 * A step's button and what happens after it: progress, a problem, or nothing.
 * While it runs, a second click has no effect.
 */
export function Action({
  label,
  runningLabel,
  running,
  blocked,
  problem,
  onRun,
  children,
}: {
  label: string;
  runningLabel: string;
  running: boolean;
  /** Why the action cannot be done now, and what to do instead. */
  blocked?: string | undefined;
  problem?: Problem | undefined;
  onRun: () => void;
  children?: ReactNode;
}) {
  const reason = useId();
  const off = running || blocked !== undefined;
  return (
    <div className="action" aria-busy={running}>
      <button
        type="button"
        // Not `disabled`: the button keeps the focus, and its reason can be read.
        aria-disabled={off}
        aria-describedby={blocked ? reason : undefined}
        onClick={() => {
          if (!off) onRun();
        }}
      >
        {running && <span className="spinner" aria-hidden="true" />}
        {running ? runningLabel : label}
      </button>
      {blocked && (
        <p id={reason} className="notice">
          {blocked}
        </p>
      )}
      {running && <Waiting />}
      {problem && !running && problem.message !== blocked && (
        <p className="notice problem" role="alert">
          {problem.message}
        </p>
      )}
      {children}
    </div>
  );
}

/** Says how long it usually takes, then that it is taking longer. */
function Waiting() {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), LONG_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p className="secondary" role="status">
      {long ? 'Testnet is slower than usual. Still waiting, for up to a minute.' : 'Waiting for Stellar testnet, usually 5 to 15 seconds.'}
    </p>
  );
}
