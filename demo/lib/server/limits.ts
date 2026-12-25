import { Trouble } from './problem.ts';

const MINUTE_MS = 60_000;
const WINDOW_MS = 10 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Most payments for one visitor in a day, so that a few cannot take them all. */
const DAILY_PAYMENTS = 5;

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
 * @param address - IP address of the visitor
 * @throws {Trouble} if the visitor, or everyone together, did it too often
 */
export function count(what: Limited, address: string, now = Date.now()): void {
  for (const [key, times] of uses) {
    if (times.at(-1)! <= now - DAY_MS) uses.delete(key);
  }
  const mine = `${what}:${visitorAt(address)}`;
  const since = (key: string, span: number) => (uses.get(key) ?? []).filter((time) => time > now - span);

  const today = since(mine, DAY_MS);
  if (what === 'pay' && today.length >= DAILY_PAYMENTS) {
    const hours = Math.max(1, Math.ceil((today[0]! + DAY_MS - now) / (60 * MINUTE_MS)));
    throw new Trouble(
      'limit',
      `One visitor gets ${DAILY_PAYMENTS} payments in 24 hours, so that others can try too. Try again in ${plural(hours, 'hour')}. The next steps still work.`,
    );
  }
  for (const [key, limit] of [[mine, LIMITS[what].visitor], [what, LIMITS[what].everyone]] as const) {
    const times = since(key, WINDOW_MS);
    if (times.length >= limit) {
      const minutes = Math.max(1, Math.ceil((times[0]! + WINDOW_MS - now) / MINUTE_MS));
      throw new Trouble('limit', `This was used too often in the last ten minutes. Try again in ${plural(minutes, 'minute')}.`);
    }
  }
  uses.set(mine, [...today, now]);
  uses.set(what, [...since(what, WINDOW_MS), now]);
}

/** One home or server usually holds 2^64 IPv6 addresses: they count as one visitor. */
function visitorAt(address: string): string {
  if (!address.includes(':') || address.includes('.')) return address;
  const [start = '', end] = address.split('::');
  const groups = start.split(':');
  if (end !== undefined) groups.push('0', '0', '0', '0');
  return groups.slice(0, 4).map((group) => parseInt(group || '0', 16).toString(16)).join(':');
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count > 1 ? 's' : ''}`;
}

/** For tests. */
export function resetLimits(): void {
  uses.clear();
}
