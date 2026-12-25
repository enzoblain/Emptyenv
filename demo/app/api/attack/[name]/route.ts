import { attacks } from '../../../../lib/server/attacks.ts';
import { admit, respond } from '../../../../lib/server/respond.ts';
import { ATTACKS } from '../../../../lib/types.ts';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Runs one of the site's attacks. Its name is the only choice the caller has. */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  const attack = ATTACKS.find((known) => known === name);
  if (!attack) return new Response(null, { status: 404 });
  return respond(async () => {
    admit(request, 'attack');
    return attacks[attack]();
  });
}
