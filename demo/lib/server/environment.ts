import { StrKey } from '@stellar/stellar-sdk';
import type { EnvironmentList, Variable } from '../types.ts';
import { place } from './identity.ts';

/** What each variable of this application is worth to a thief. */
const OWN: Record<string, { shown: 'value' | 'never'; empty: string; can: string; cannot: string }> = {
  FEE_PAYER_SECRET_KEY: {
    shown: 'never',
    empty: '(empty)',
    can: "Pay network fees and spend this key's own XLM, down to nothing. Payments then stop until the server gets a new fee key.",
    cannot: "Move the account's money or change its rules.",
  },
  EMPTYENV_ACCOUNT_ID: {
    shown: 'value',
    empty: '(empty)',
    can: 'Be looked up by anyone: it is a public address.',
    cannot: 'Authorize anything.',
  },
  DEMO_RECIPIENT: {
    shown: 'value',
    empty: '(empty)',
    can: 'Be looked up by anyone: it is a public address.',
    cannot: 'Send the money elsewhere if it is changed: the account keeps its own list.',
  },
  STELLAR_RPC_URL: {
    // A private server's address can hold an access key.
    shown: 'never',
    empty: '(empty: the public testnet server)',
    can: 'Read the ledger and submit transactions.',
    cannot: 'Sign anything.',
  },
  STELLAR_NETWORK_PASSPHRASE: {
    shown: 'value',
    empty: '(empty: testnet)',
    can: 'Name the network, which is public.',
    cannot: 'Sign anything.',
  },
};

/** Exist only where the local test issuer plays Vercel. */
const TEST_ONLY: typeof OWN = {
  DEMO_TOKENS: {
    shown: 'value',
    empty: '(empty)',
    can: 'Tell this local site to use the test issuer.',
    cannot: 'Do so on Vercel: the site refuses to work there with it.',
  },
  EMPTYENV_TEST_ISSUER_KEY: {
    shown: 'never',
    empty: '(empty)',
    can: "Sign test tokens, and so pay the approved wallet, up to the daily cap. It plays Vercel's own key, which no deployment holds.",
    cannot: 'Pay anyone else, or exist on Vercel: an account for a deployed site does not trust it.',
  },
};

/** Listed only if it is there: Vercel gives it to functions with each request instead. */
const FUNCTION_TOKEN: typeof OWN = {
  VERCEL_OIDC_TOKEN: {
    shown: 'never',
    empty: '(empty)',
    can: 'Until it expires, ask for payment tokens and pay the approved wallet, up to the daily cap.',
    cannot: 'Pay anyone else, go over the cap or change a rule.',
  },
};

/**
 * Lists the variables that this process really has. A secret is described, and
 * no part of it is shown.
 */
export function listEnvironment(env: NodeJS.ProcessEnv = process.env): EnvironmentList {
  const known = { ...OWN, ...(place() === 'test' && TEST_ONLY), ...(env.VERCEL_OIDC_TOKEN && FUNCTION_TOKEN) };
  const own = Object.entries(known).map(([name, { shown, empty, can, cannot }]): Variable => {
    const value = env[name];
    if (!value) return { name, value: empty, secret: false, can, cannot };
    // A key pasted in the wrong variable stays hidden too.
    const secret = shown === 'never' || StrKey.isValidEd25519SecretSeed(value.trim());
    return { name, value: secret ? `(${value.length} characters, hidden)` : value, secret, can, cannot };
  });
  const others = Object.keys(env)
    .filter((name) => !(name in known))
    .sort();
  return { own, others };
}
