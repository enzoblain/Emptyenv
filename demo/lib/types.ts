/** What the server and the page say to each other. Nothing here is ever secret. */

/** Where a result can be checked. A simulation leaves nothing on the ledger. */
export type Evidence = { transaction: string } | 'simulation';

/** One thing that was tried. It went as planned if `expected` equals `actual`. */
export interface Check {
  title: string;
  expected: string;
  actual: string;
  /** The reason, in the words of `docs/api.md`. */
  because?: string | undefined;
  evidence: Evidence;
}

/** An attack, or what the preview deployment did. */
export interface AttackResult {
  checks: Check[];
  /** What the visitor must know to read the checks. */
  note?: string | undefined;
  /** The payment that was attacked, if it was already on the ledger. */
  attacked?: { transaction: string; at: string } | undefined;
}

export const ATTACKS = ['steal', 'replay', 'preview'] as const;
export type Attack = (typeof ATTACKS)[number];

/** Amounts are decimal text: JSON has no big integers. */
export interface Status {
  account: string;
  recipient: string;
  /** `test USDC`, or `test XLM` for the native token. */
  token: string;
  /** Sent by one click. */
  amount: string;
  accountBalance: string;
  recipientBalance: string;
  dailyCap: string;
  paidToday: string;
  /** Kept out of the payouts, so that the attacks meet an account that could pay. */
  reserve: string;
  feeKey: string;
  feeBalance: string;
  /** Issuer that the account trusts, read from the contract. */
  issuer: string;
  /** Why no payment can be made now. */
  blocked?: Problem | undefined;
}

export type ProblemCode =
  | 'cap'
  | 'expired'
  | 'fees'
  | 'funds'
  | 'limit'
  | 'nothing-to-replay'
  | 'paused'
  | 'refused'
  | 'setup'
  | 'slow'
  | 'token'
  | 'unclear'
  | 'wrong-place';

/** Why something was not done, and what to do next. */
export interface Problem {
  code: ProblemCode;
  message: string;
}

/** One environment variable, as the page lists it. */
export interface Variable {
  name: string;
  /** Shown as is: public, or a description in place of a secret. */
  value: string;
  secret: boolean;
  can: string;
  cannot: string;
}

export interface EnvironmentList {
  /** Variables that this application defines. */
  own: Variable[];
  /** Names of every other variable of the process. */
  others: string[];
}

/** A result kept in the repository, for when testnet's RPC servers have forgotten it. */
export interface Recorded {
  step: 'pay' | Attack;
  title: string;
  result: string;
  because?: string;
  transaction: string;
  /** Ledger close time, UTC. */
  at: string;
  tokens: 'test issuer' | 'Vercel';
}

/** Where the site runs, as far as its tokens are concerned. */
export type Place = 'test' | 'production' | 'preview' | 'outside-vercel';
