/**
 * Local test issuer. **Its tokens are not signed by Vercel**: only an account
 * created to trust it accepts them.
 *
 * It lives in its own entry point, is never a default, cannot be enabled by an
 * environment variable, and announces itself on stderr every time it is used.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import type { TokenSource } from './token-source.ts';

/** `iss` of every test token. `.invalid` can never be a real domain. */
export const TEST_ISSUER = 'https://test-issuer.invalid/emptyenv';

const TOKEN_SECONDS = 2 * 60 * 60;

export interface TestIssuerOptions {
  /** `project_id` of the tokens. */
  projectId: string;
  /** Private key from an earlier `exportKey()`. A new one by default. */
  key?: string;
  /** Receives the announcements. Defaults to `console.warn`. */
  announce?: (message: string) => void;
}

/** Claims to change, to produce a token that an account must refuse. */
export interface TestTokenClaims {
  aud?: string;
  iss?: string;
  project_id?: string;
  environment?: string;
  exp?: number;
  nbf?: number;
}

export interface TestIssuer {
  issuer: string;
  /** Public key set, in the format Vercel publishes. */
  keySet(): { keys: { kid: string; kty: string; alg: string; n: string; e: string }[] };
  /** A source for `vercelSigner`. */
  tokenSource(claims?: TestTokenClaims): TokenSource;
  /** The private key, to store outside the repository and reuse later. */
  exportKey(): string;
}

/**
 * Creates a test issuer.
 *
 * @throws {Error} on a production deployment of Vercel, or if `key` is invalid
 */
export function createTestIssuer({
  projectId,
  key,
  announce = console.warn,
}: TestIssuerOptions): TestIssuer {
  if (process.env.VERCEL_ENV === 'production') {
    throw new Error('the test issuer cannot be used on a production deployment');
  }
  const privateKey = key
    ? readKey(key)
    : generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const { n, e } = createPublicKey(privateKey).export({ format: 'jwk' }) as { n: string; e: string };
  const kid = `test-${createHash('sha256').update(n).digest('hex').slice(0, 16)}`;
  announce('TEST ISSUER: tokens are signed by a local test key, not by Vercel.');

  return {
    issuer: TEST_ISSUER,
    keySet: () => ({ keys: [{ kid, kty: 'RSA', alg: 'RS256', n, e }] }),
    exportKey: () => privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    tokenSource: (claims = {}) => ({
      async getToken(audience) {
        announce(`TEST ISSUER: issuing a test token for ${audience.slice(0, 8)}…`);
        const now = Math.floor(Date.now() / 1000);
        const input = [
          { alg: 'RS256', typ: 'JWT', kid },
          {
            iss: TEST_ISSUER,
            sub: 'owner:test:project:test:environment:production',
            aud: audience,
            iat: now,
            nbf: now,
            exp: now + TOKEN_SECONDS,
            project_id: projectId,
            environment: 'production',
            // Real exchanged tokens carry a nested actor with its own audience.
            act: { aud: 'https://test-issuer.invalid', iat: now },
            ...claims,
          },
        ]
          .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
          .join('.');
        return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
      },
    }),
  };
}

function readKey(key: string) {
  try {
    return createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' });
  } catch {
    // The original error is dropped: it is about key material.
    throw new Error('the test issuer key is not a base64 PKCS#8 key');
  }
}
