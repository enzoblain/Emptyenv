import { startPayment } from '../../../lib/server/payment.ts';
import { admit, respond } from '../../../lib/server/respond.ts';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Authorizes the site's one payment and returns it sealed. Takes no parameter. */
export function POST(request: Request): Promise<Response> {
  return respond(async () => {
    admit(request, 'pay');
    return startPayment();
  });
}
