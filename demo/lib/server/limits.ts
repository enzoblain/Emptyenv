import { Trouble } from './problem.ts';

const WINDOW_MS = 10 * 60_000;

/** Most uses in ten minutes, by one visitor and by everyone on this instance. */
const LIMITS = {
  pay: { visitor: 3, everyone: 20 },
  // Repeats of a payment that was already counted.
  send: { visitor: 20, everyone: 200 },
  attack: { visitor: 9, everyone: 60 },
} as const;

export type Limited = keyof typeof LIMITS;

const uses = new Map<string, number[]>();

/**
 * Counts one use. This protects the fee key and the daily cap from one eager
 * visitor. It only knows this instance of the function: the hard limit on the
 * money is the cap in the contract.
 *
 * @throws {Trouble} if the visitor, or everyone together, did it too often
 */
export function count(what: Limited, visitor: string, now = Date.now()): void {
  const { visitor: perVisitor, everyone } = LIMITS[what];
  for (const [key, times] of uses) {
    if (times.at(-1)! <= now - WINDOW_MS) uses.delete(key);
  }
  const counted = [
    [`${what}:${visitor}`, perVisitor],
    [`${what}`, everyone],
  ] as const;
  const recent = (key: string) => (uses.get(key) ?? []).filter((time) => time > now - WINDOW_MS);
  for (const [key, limit] of counted) {
    const times = recent(key);
    if (times.length >= limit) {
      const minutes = Math.max(1, Math.ceil((times[0]! + WINDOW_MS - now) / 60_000));
      throw new Trouble('limit', `This was used too often in the last ten minutes. Try again in ${minutes} minute${minutes > 1 ? 's' : ''}.`);
    }
  }
  for (const [key] of counted) uses.set(key, [...recent(key), now]);
}

/** For tests. */
export function resetLimits(): void {
  uses.clear();
}
