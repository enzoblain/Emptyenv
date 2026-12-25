import { createPublicKey, verify } from 'node:crypto';

const KNOWN_ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'ES256', 'EdDSA'];
const KNOWN_ENVIRONMENTS = ['production', 'preview', 'development'];

/**
 * Splits and decodes a compact JWT without checking its signature.
 *
 * @param {string} token
 * @returns {{ header: object, claims: object, segments: string[] }}
 * @throws {Error} with a fixed message, so the token never reaches an error.
 */
export function parseJwt(token) {
  const segments = typeof token === 'string' ? token.split('.') : [];
  if (segments.length !== 3 || segments.some((part) => !/^[\w-]+$/.test(part))) {
    throw new Error('malformed token');
  }
  try {
    const [header, claims] = segments
      .slice(0, 2)
      .map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
    if (![header, claims].every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
      throw new Error();
    }
    return { header, claims, segments };
  } catch {
    // JSON.parse quotes its input in the message: never rethrow it.
    throw new Error('malformed token');
  }
}

const difference = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? a - b : null);

const oneOf = (allowed, value) => {
  if (value === undefined) return 'absent';
  return allowed.includes(value) ? value : 'other';
};

function issuerKind(iss) {
  if (iss === 'https://oidc.vercel.com') return 'global';
  return /^https:\/\/oidc\.vercel\.com\/[\w-]+$/.test(iss) ? 'team' : 'other';
}

/** Levels of nesting of a JSON value; a flat object has one. */
function depth(value) {
  if (!value || typeof value !== 'object') return 0;
  return 1 + Math.max(0, ...Object.values(value).map(depth));
}

const hasEscape = (segment) => Buffer.from(segment, 'base64url').includes('\\');

/**
 * Describes a token with facts that are safe to publish: lengths, claim names,
 * durations and values from fixed lists. Team, project and deployment values
 * are never copied.
 *
 * @param {string} token
 * @param {string} [expectedIssuer] compared with the token's, never copied
 * @returns {object}
 */
export function describeToken(token, expectedIssuer) {
  const { header, claims, segments } = parseJwt(token);
  return {
    lengthBytes: Buffer.byteLength(token),
    segmentLengthsBytes: segments.map((part) => part.length),
    headerNames: Object.keys(header),
    claimNames: Object.keys(claims),
    algorithm: oneOf(KNOWN_ALGORITHMS, header.alg),
    issuerKind: issuerKind(claims.iss),
    issuerMatches: expectedIssuer ? claims.iss === expectedIssuer : null,
    environment: oneOf(KNOWN_ENVIRONMENTS, claims.environment),
    audienceIsArray: Array.isArray(claims.aud),
    lifetimeSeconds: difference(claims.exp, claims.iat),
    notBeforeOffsetSeconds: difference(claims.nbf, claims.iat),
    timesAreIntegers: Number.isInteger(claims.exp) && Number.isInteger(claims.nbf),
    depth: depth(claims),
    hasEscapes: segments.slice(0, 2).some(hasEscape),
  };
}

/**
 * Checks an RS256 signature against the key set published by the token's own
 * issuer, which must be Vercel's.
 *
 * @param {string} token
 * @param {typeof fetch} fetchFn
 * @returns {Promise<{ valid: boolean, keyBits: number | null }>}
 */
export async function checkSignature(token, fetchFn) {
  const { header, claims, segments } = parseJwt(token);
  if (header.alg !== 'RS256' || issuerKind(claims.iss) === 'other') {
    return { valid: false, keyBits: null };
  }
  const response = await fetchFn(`${claims.iss}/.well-known/jwks`, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('key set unavailable');
  const { keys } = await response.json();
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) return { valid: false, keyBits: null };
  const key = createPublicKey({ key: jwk, format: 'jwk' });
  return {
    valid: verify(
      'RSA-SHA256',
      Buffer.from(`${segments[0]}.${segments[1]}`),
      key,
      Buffer.from(segments[2], 'base64url'),
    ),
    keyBits: key.asymmetricKeyDetails.modulusLength,
  };
}
