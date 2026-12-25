import { getVercelOidcToken } from '@vercel/oidc';
import { EmptyenvError } from './errors.ts';

/** Where the server's proof of identity comes from. */
export interface TokenSource {
  /**
   * Returns a signed identity token (compact JWT) whose `aud` is `audience`.
   * Called once per payment: each audience is a new call hash.
   */
  getToken(audience: string): Promise<string>;
}

const EXCHANGE_TIMEOUT_MS = 20_000;

/**
 * Tokens issued by Vercel to the running function. This is the default source
 * and the only one that works in production.
 */
export function vercelTokenSource(): TokenSource {
  return {
    async getToken(audience) {
      try {
        return await getVercelOidcToken({
          audience,
          signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
        });
      } catch {
        // The original error can hold text sent back by the token endpoint, so
        // it is dropped: nothing guarantees that it does not quote a token.
        throw new EmptyenvError(
          'token',
          'Vercel did not issue an identity token for this payment. Check that this code runs in a Vercel function and that OIDC is enabled in the project settings (Security), then try again.',
          { retry: 'new' },
        );
      }
    },
  };
}
