import { createHash, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { runSpike } from '../lib/spike.js';

const reply = (status, body) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const digest = (value) => createHash('sha256').update(value).digest();

/**
 * GET /api/token-spike, with `Authorization: Bearer <SPIKE_ACCESS_KEY>`.
 *
 * The report is safe to publish; the key only stops strangers from spending
 * the project's exchange quota. `X-Expected-Issuer` is compared with the tokens'
 * issuer: the report says whether they match, not who the team is. Without a configured key the route is closed.
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
export async function GET(request) {
  const accessKey = process.env.SPIKE_ACCESS_KEY ?? '';
  if (accessKey.length < 32) return reply(503, { error: 'access key not configured' });
  const given = request.headers.get('authorization') ?? '';
  if (!timingSafeEqual(digest(given), digest(`Bearer ${accessKey}`))) {
    return reply(401, { error: 'unauthorized' });
  }
  const token = request.headers.get('x-vercel-oidc-token');
  if (!token) return reply(503, { error: 'no OIDC token: is OIDC enabled for this project?' });
  try {
    return reply(200, await runSpike(token, fetch, sleep, request.headers.get('x-expected-issuer') ?? undefined));
  } catch {
    // The cause is dropped on purpose: an error could quote a token.
    return reply(500, { error: 'spike failed' });
  }
}
