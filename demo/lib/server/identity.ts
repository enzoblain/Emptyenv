import { type TokenSource, vercelTokenSource } from 'emptyenv';
import type { TestTokenClaims } from 'emptyenv/testing';
import type { Place } from '../types.ts';
import { Trouble } from './problem.ts';

/** `project_id` of the tokens made by the local test issuer. */
export const TEST_PROJECT = 'prj_emptyenv_demo';

/** Who vouches for this server. */
export interface Identity {
  place: Place;
  /** Tokens for this server. Only the test issuer can change their claims. */
  tokens(claims?: TestTokenClaims): TokenSource;
}

/**
 * Where this server gets its tokens: Vercel, unless `DEMO_TOKENS=test-issuer`
 * says otherwise in full. Nothing falls back to the test issuer.
 *
 * @throws {Trouble} if the setting is unknown, or asks for the test issuer on Vercel
 */
export function place(): Place {
  const { DEMO_TOKENS: choice, VERCEL: onVercel, VERCEL_ENV: environment } = process.env;
  if (!choice) {
    if (environment === 'production' || environment === 'preview') return environment;
    return 'outside-vercel';
  }
  if (choice !== 'test-issuer') {
    throw new Trouble('setup', 'DEMO_TOKENS has an unknown value. Leave it empty for Vercel tokens.');
  }
  if (onVercel || environment) {
    throw new Trouble('setup', 'The test issuer cannot be used on Vercel. Remove DEMO_TOKENS from the project settings.');
  }
  return 'test';
}

/** @throws {Trouble} if this server cannot have tokens */
export async function identity(): Promise<Identity> {
  const where = place();
  if (where === 'outside-vercel') {
    throw new Trouble(
      'setup',
      'This server does not run on Vercel, so it cannot get identity tokens. To try the site on your computer, run npm run site.',
    );
  }
  if (where !== 'test') return { place: where, tokens: () => vercelTokenSource() };
  const key = process.env.EMPTYENV_TEST_ISSUER_KEY;
  if (!key) throw new Trouble('setup', 'EMPTYENV_TEST_ISSUER_KEY is missing. Start the site with npm run site.');
  // Loaded only here: a deployment never runs this module.
  const { createTestIssuer } = await import('emptyenv/testing');
  const issuer = createTestIssuer({ projectId: TEST_PROJECT, key });
  return { place: where, tokens: (claims) => issuer.tokenSource(claims) };
}
