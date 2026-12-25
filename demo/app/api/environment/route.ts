import { listEnvironment } from '../../../lib/server/environment.ts';
import { respond } from '../../../lib/server/respond.ts';

export const dynamic = 'force-dynamic';

/** `EnvironmentList`: the variables of this function, with secrets described and never shown. */
export function GET(): Promise<Response> {
  return respond(async () => listEnvironment());
}
