import { respond } from '../../../lib/server/respond.ts';
import { status } from '../../../lib/server/status.ts';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** `Status`: what the ledger says about the account now. */
export function GET(): Promise<Response> {
  return respond(status, 25_000);
}
