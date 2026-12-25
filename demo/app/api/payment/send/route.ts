import { finishPayment } from '../../../../lib/server/payment.ts';
import { admit, respond, sealedPayment } from '../../../../lib/server/respond.ts';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Sends a sealed payment. Repeating it never pays twice. */
export function POST(request: Request): Promise<Response> {
  return respond(async () => {
    admit(request, 'send');
    return finishPayment(await sealedPayment(request));
  });
}
