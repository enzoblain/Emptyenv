import { CliError } from './failure.ts';

/** An issuer key in the form the contract stores. */
export interface SigningKey {
  kid: string;
  modulus: Uint8Array;
}

/**
 * Issuer of the tokens that name a custom audience, for one Vercel team.
 *
 * @throws {CliError} if `team` is not a team slug
 */
export function vercelIssuer(team: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(team)) {
    throw new CliError(`"${team}" is not a Vercel team slug: it is the part after vercel.com/ in the dashboard's address.`);
  }
  return `https://oidc.vercel.com/${team}`;
}

/**
 * Downloads the key set an issuer publishes.
 *
 * @throws {CliError} if it is unavailable or holds a key the contract cannot use
 */
export async function fetchSigningKeys(
  issuer: string,
  fetchFn: typeof fetch = fetch,
): Promise<SigningKey[]> {
  let keySet: unknown;
  try {
    const response = await fetchFn(`${issuer}/.well-known/jwks`, {
      // Another address could publish other keys.
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error();
    keySet = await response.json();
  } catch {
    throw new CliError(`The key set of ${issuer} could not be downloaded. Check the team slug and your connection, then try again.`);
  }
  return readKeySet(keySet);
}

/** @throws {CliError} if no key is usable, or one is not RSA 2048 with exponent 65537 */
export function readKeySet(keySet: unknown): SigningKey[] {
  const keys = (keySet as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys) || keys.length === 0) throw new CliError('The key set is empty.');
  return keys.map((key: Record<string, unknown>) => {
    const modulus = typeof key.n === 'string' ? new Uint8Array(Buffer.from(key.n, 'base64url')) : undefined;
    if (
      typeof key.kid !== 'string' ||
      key.kty !== 'RSA' ||
      (key.alg !== undefined && key.alg !== 'RS256') ||
      key.e !== 'AQAB' ||
      modulus?.length !== 256
    ) {
      throw new CliError('The key set holds a key that the contract cannot check: it needs RSA 2048 with exponent 65537.');
    }
    return { kid: key.kid, modulus };
  });
}
