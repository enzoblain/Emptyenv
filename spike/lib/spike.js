import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkSignature, describeToken, parseJwt } from './jwt.js';

// Not documented by Vercel: read from the source of @vercel/oidc 6.0.8. Called
// directly because the package hides the HTTP status, which is the evidence.
const EXCHANGE_URL = 'https://oidc.vercel.com/~token';

// Long enough not to match by chance, short enough to catch any useful part.
const LEAK_WINDOW = 16;

// A token can be refused only because it is seconds old and clocks differ.
const RETRY_DELAY_MS = 5_000;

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

async function describeStep({ result, expectedAudience, sourceToken, platformToken }, fetchFn, expectedIssuer) {
  const status = result.status;
  if (!result.token) return { status, tokenReturned: false };
  let claims;
  try {
    ({ claims } = parseJwt(result.token));
  } catch {
    return { status, tokenReturned: true, malformed: true };
  }
  const { claims: source } = parseJwt(sourceToken);
  const signature = await checkSignature(result.token, fetchFn).catch(() => null);
  return {
    status,
    tokenReturned: true,
    audienceMatches: claims.aud === expectedAudience,
    sameExpiryAsSource: claims.exp === source.exp,
    actorAudience: actorAudience(claims, source, parseJwt(platformToken).claims),
    nestedActor: claims.act?.act !== undefined,
    signatureValid: signature?.valid ?? 'unknown',
    keyBits: signature?.keyBits ?? null,
    ...describeToken(result.token, expectedIssuer),
  };
}

const isClientError = (status) => status >= 400 && status < 500;

// 408 and 429 say "later", not "never".
const isRefusal = (status) => isClientError(status) && ![408, 429].includes(status);

const usable = (step) =>
  step.tokenReturned && step.audienceMatches === true && step.signatureValid === true;

/**
 * Says whether one path from the A token ends with a valid token for B.
 *
 * @param {object[]} steps described exchanges, in order; the path stops at the
 *   first one that returns no readable token
 * @param {number} length number of exchanges in the complete path
 * @returns {'accepted' | 'refused' | 'inconclusive'}
 */
export function pathOutcome(steps, length) {
  const last = steps.at(-1);
  if (steps.length === length && usable(last)) return 'accepted';
  return isRefusal(last.status) ? 'refused' : 'inconclusive';
}

/**
 * Decides whether a token already exchanged for A can be turned into one for
 * B. "no" needs every path to be refused while the platform token was accepted
 * for the same B; anything unclear is "inconclusive".
 *
 * @param {object} first platform token to A
 * @param {object} control platform token to B
 * @param {string[]} outcomes one per path, from `pathOutcome`
 * @returns {'yes' | 'no' | 'inconclusive'}
 */
export function reexchangeVerdict(first, control, outcomes) {
  if (!usable(first) || !usable(control)) return 'inconclusive';
  if (outcomes.includes('accepted')) return 'yes';
  const allRefused = outcomes.length > 0 && outcomes.every((outcome) => outcome === 'refused');
  return allRefused ? 'no' : 'inconclusive';
}

const isReadable = (token) => {
  try {
    return Boolean(parseJwt(token));
  } catch {
    return false;
  }
};

/**
 * Runs every measurement and returns publishable facts only.
 *
 * Exchanges run one after the other to stay clear of the rate limit. The worst
 * case is 155 seconds: 2 single exchanges (10 s each), 5 retried ones (25 s
 * each), then the key sets in parallel (10 s). `maxDuration` in vercel.json is
 * above it.
 *
 * @param {string} platformToken the function's own OIDC token
 * @param {typeof fetch} [fetchFn]
 * @param {(ms: number) => Promise<unknown>} [wait]
 * @param {string} [expectedIssuer] issuer that a contract would trust
 * @returns {Promise<object>}
 */
export async function runSpike(platformToken, fetchFn = fetch, wait = sleep, expectedIssuer = undefined) {
  // Same shape as the real audience: a 32-byte call hash in hexadecimal.
  const audienceA = randomBytes(32).toString('hex');
  const audienceB = randomBytes(32).toString('hex');
  const defaultAudience = parseJwt(platformToken).claims.aud;
  const seen = [platformToken];

  // `audience` is what is asked for, `expectedAudience` what should come back.
  const step = async (sourceToken, audience, { expectedAudience = audience, retry = false } = {}) => {
    let result = await exchange(sourceToken, audience, fetchFn);
    if (result.token) seen.push(result.token);
    if (retry && isClientError(result.status)) {
      await wait(RETRY_DELAY_MS);
      result = await exchange(sourceToken, audience, fetchFn);
      if (result.token) seen.push(result.token);
    }
    return { result, expectedAudience, sourceToken, platformToken };
  };
  const describe = (raw) => describeStep(raw, fetchFn, expectedIssuer);

  const toA = await step(platformToken, audienceA);
  const toB = await step(platformToken, audienceB);

  // The audience asked for before B; `undefined` leaves it out of the request.
  const paths = { direct: [], withoutAudience: [undefined], defaultAudience: [defaultAudience] };
  const rawPaths = {};
  for (const [name, detour] of Object.entries(isReadable(toA.result.token) ? paths : {})) {
    const steps = [];
    let token = toA.result.token;
    for (const audience of [...detour, audienceB]) {
      const expectedAudience = audience === audienceB ? audienceB : defaultAudience;
      steps.push(await step(token, audience, { expectedAudience, retry: true }));
      token = steps.at(-1).result.token;
      if (!isReadable(token)) break;
    }
    rawPaths[name] = steps;
  }

  const [first, control, ...described] = await Promise.all([
    describe(toA),
    describe(toB),
    ...Object.entries(rawPaths).map(async ([name, raw]) => {
      const steps = await Promise.all(raw.map(describe));
      return [name, { outcome: pathOutcome(steps, paths[name].length + 1), steps }];
    }),
  ]);
  const report = {
    customAudience: usable(first) ? 'yes' : 'inconclusive',
    reexchange: reexchangeVerdict(first, control, described.map(([, path]) => path.outcome)),
    platformToken: describeToken(platformToken),
    platformToA: first,
    platformToB: control,
    reexchangePaths: Object.fromEntries(described),
  };
  return assertNoToken(report, seen);
}
