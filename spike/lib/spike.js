import { randomBytes } from 'node:crypto';
import { checkSignature, describeToken, parseJwt } from './jwt.js';

// Not documented by Vercel: read from the source of @vercel/oidc 6.0.8. Called
// directly because the package hides the HTTP status, which is the evidence.
const EXCHANGE_URL = 'https://oidc.vercel.com/~token';

// Long enough not to match by chance, short enough to catch any useful part.
const LEAK_WINDOW = 16;

/**
 * Last line of defence: refuses a report that contains any 16 consecutive
 * characters of a token seen during the run.
 *
 * @param {object} report
 * @param {string[]} tokens
 * @returns {object} the same report
 * @throws {Error} if a part of a token is found.
 */
export function assertNoToken(report, tokens) {
  const text = JSON.stringify(report);
  for (const token of tokens) {
    for (let i = 0; i + LEAK_WINDOW <= token.length; i++) {
      if (text.includes(token.slice(i, i + LEAK_WINDOW))) throw new Error('token in report');
    }
  }
  return report;
}

async function exchange(token, audience, fetchFn) {
  let response;
  try {
    response = await fetchFn(EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token, aud: audience }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { status: null, token: null };
  }
  const body = response.ok ? await response.json().catch(() => null) : null;
  return {
    status: response.status,
    token: typeof body?.token === 'string' ? body.token : null,
  };
}

/** Says whose audience the `act` claim records, without copying it. */
function actorAudience(claims, sourceClaims, platformClaims) {
  if (claims.act?.aud === undefined) return 'absent';
  if (claims.act.aud === platformClaims.aud) return 'platform';
  return claims.act.aud === sourceClaims.aud ? 'source' : 'other';
}

async function describeExchange(result, audience, sourceToken, platformToken, fetchFn) {
  if (!result.token) return { status: result.status, tokenReturned: false };
  const { claims } = parseJwt(result.token);
  const { claims: source } = parseJwt(sourceToken);
  const signature = await checkSignature(result.token, fetchFn).catch(() => null);
  return {
    status: result.status,
    tokenReturned: true,
    audienceMatches: claims.aud === audience,
    sameExpiryAsSource: claims.exp === source.exp,
    actorAudience: actorAudience(claims, source, parseJwt(platformToken).claims),
    nestedActor: claims.act?.act !== undefined,
    signatureValid: signature?.valid ?? 'unknown',
    keyBits: signature?.keyBits ?? null,
    ...describeToken(result.token),
  };
}

const usable = (step) =>
  step.tokenReturned && step.audienceMatches && step.signatureValid === true;

/**
 * Decides whether a token already exchanged for audience A can be turned into
 * one for audience B. "no" needs a client-error refusal while the platform
 * token was accepted for the same B; anything unclear is "inconclusive".
 *
 * @param {object} first platform token to A
 * @param {object} control platform token to B
 * @param {object} second A token to B
 * @returns {'yes' | 'no' | 'inconclusive'}
 */
export function reexchangeVerdict(first, control, second) {
  if (!usable(first) || !usable(control)) return 'inconclusive';
  if (usable(second)) return 'yes';
  const refused = second.status >= 400 && second.status < 500;
  // 408 and 429 say "later", not "never".
  return refused && ![408, 429].includes(second.status) ? 'no' : 'inconclusive';
}

/**
 * Runs the four measurements and returns publishable facts only.
 *
 * @param {string} platformToken the function's own OIDC token
 * @param {typeof fetch} [fetchFn]
 * @returns {Promise<object>}
 */
export async function runSpike(platformToken, fetchFn = fetch) {
  // Same shape as the real audience: a 32-byte call hash in hexadecimal.
  const audienceA = randomBytes(32).toString('hex');
  const audienceB = randomBytes(32).toString('hex');

  const toA = await exchange(platformToken, audienceA, fetchFn);
  const toB = await exchange(platformToken, audienceB, fetchFn);
  const again = toA.token
    ? await exchange(toA.token, audienceB, fetchFn)
    : { status: null, token: null };

  const [first, control, second] = await Promise.all([
    describeExchange(toA, audienceA, platformToken, platformToken, fetchFn),
    describeExchange(toB, audienceB, platformToken, platformToken, fetchFn),
    describeExchange(again, audienceB, toA.token, platformToken, fetchFn),
  ]);
  const report = {
    customAudience: usable(first) ? 'yes' : 'inconclusive',
    reexchange: reexchangeVerdict(first, control, second),
    platformToken: describeToken(platformToken),
    platformToA: first,
    platformToB: control,
    aToB: second,
  };
  return assertNoToken(
    report,
    [platformToken, toA.token, toB.token, again.token].filter(Boolean),
  );
}
