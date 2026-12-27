import type { Status } from '../types.ts';
import { readStatus } from './account-state.ts';

const STATUS_KEPT_MS = 3_000;

let latest: { status: Promise<Status>; until: number } | undefined;

/** Reads the site's state from the ledger. Requests close together share one answer. */
export function status(): Promise<Status> {
  if (!latest || Date.now() > latest.until) {
    const status = readStatus();
    const entry = { status, until: Date.now() + STATUS_KEPT_MS };
    latest = entry;
    status.catch(() => {
      if (latest === entry) latest = undefined;
    });
  }
  return latest.status;
}

/** Forgets the shared answer, once a payment changed it. */
export function forgetStatus(): void {
  latest = undefined;
}
