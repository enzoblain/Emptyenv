/** Reads the report of the token spike: the written rule, then what the contract requires. */
import { CliError } from '../../cli/src/failure.ts';

/** Limits of `soroban/src/verifier/`. */
const MAX_TOKEN_BYTES = 4096;
const MAX_LIFETIME = 86_400;
const MAX_CLOCK_SKEW = 60;
const MAX_MEMBERS = 48;
const MAX_DEPTH = 8;
const CLAIMS = ['iss', 'aud', 'exp', 'nbf', 'project_id', 'environment'];

/** Facts about one token, from `describeToken` in `spike/lib/jwt.js`. */
export interface TokenFacts {
  tokenReturned?: boolean;
  signatureValid?: boolean | 'unknown';
  keyBits?: number | null;
  lengthBytes?: number;
  headerNames?: string[];
  claimNames?: string[];
  algorithm?: string;
  issuerKind?: string;
  issuerMatches?: boolean | null;
  environment?: string;
  audienceIsArray?: boolean;
  lifetimeSeconds?: number | null;
  notBeforeOffsetSeconds?: number | null;
  timesAreIntegers?: boolean;
  depth?: number;
  hasEscapes?: boolean;
}

export interface SpikeReport {
  customAudience: 'yes' | 'inconclusive';
  reexchange: 'yes' | 'no' | 'inconclusive';
  platformToA: TokenFacts;
}

/** One result of the spike and the file, in `docs/`, that keeps it. Names sort by date. */
export interface Measured {
  file: string;
  report: SpikeReport;
}

/**
 * Applies the switch rule to every result so far, oldest first. One `yes` is
 * enough for good: a later `no` does not make published tokens safe.
 *
 * @returns why the deployment must stop, or undefined to go on
 */
export function stopReason(history: Measured[]): string | undefined {
  const toKms = '\nThe rule in docs/token-spike.md says to switch to Vercel KMS before going on.';
  if (history.some(({ report }) => report.reexchange === 'yes')) {
    return `Vercel exchanged a token already bound to one payment for a token bound to another. Tokens are public on the ledger, so anyone could pay with them.${toKms}`;
  }
  const last = history.at(-1)?.report;
  if (last && last.reexchange !== 'no') {
    return `Repeated runs could not show that Vercel refuses to exchange a token again, which the rule treats as a yes.${toKms}`;
  }
  const problems = last ? mismatches(last) : [];
  if (problems.length > 0) {
    return `Vercel's token is safe to use, but the contract would refuse it:\n${problems.map((line) => `  - ${line}`).join('\n')}`;
  }
  return undefined;
}

/** Every way in which the token bound to a payment differs from what the contract accepts. */
export function mismatches({ customAudience, platformToA: token }: SpikeReport): string[] {
  const found: string[] = [];
  const require = (ok: boolean, problem: string) => {
    if (!ok) found.push(problem);
  };
  require(customAudience === 'yes', 'no valid token was issued for a 64-character audience');
  if (!token.tokenReturned) return found;
  require(token.audienceIsArray === false, '`aud` is a list; the contract reads plain text');
  const missing = CLAIMS.filter((name) => !token.claimNames?.includes(name));
  require(missing.length === 0, `missing claims: ${missing.join(', ')}`);
  require((token.lengthBytes ?? Infinity) <= MAX_TOKEN_BYTES, `the token has ${token.lengthBytes} bytes; the contract accepts ${MAX_TOKEN_BYTES}`);
  require(token.issuerKind === 'team' && token.issuerMatches === true, '`iss` is not https://oidc.vercel.com/<team> for the team that was confirmed');
  require(token.algorithm === 'RS256' && token.keyBits === 2048, `signed with ${token.algorithm}, ${token.keyBits} bits; the contract verifies RS256 with 2048 bits`);
  require(token.headerNames?.includes('kid') === true && !token.headerNames.includes('crit'), 'the header needs `kid` and must not have `crit`');
  require(token.environment === 'production', `\`environment\` is ${token.environment} on a production deployment`);
  require(token.timesAreIntegers === true, '`exp` and `nbf` must be whole numbers');
  const lifetime = token.lifetimeSeconds ?? 0;
  require(lifetime > 0 && lifetime <= MAX_LIFETIME, `the token lives ${token.lifetimeSeconds} seconds; the contract accepts up to ${MAX_LIFETIME}`);
  require((token.notBeforeOffsetSeconds ?? Infinity) <= MAX_CLOCK_SKEW, `the token is valid ${token.notBeforeOffsetSeconds} seconds after its issue; the contract waits ${MAX_CLOCK_SKEW} at most`);
  require((token.claimNames?.length ?? 0) <= MAX_MEMBERS && (token.depth ?? Infinity) <= MAX_DEPTH, 'the claims are too many or too deeply nested');
  require(token.hasEscapes === false, 'the token holds escaped characters, which the contract may refuse');
  return found;
}

/**
 * The spike already removes tokens. This second look keeps anything long, or
 * the team's name, out of a file made to be published.
 *
 * @throws {CliError} if the report is not what the spike writes
 */
export function publishable(report: SpikeReport, team: string): string {
  const visit = (value: unknown): void => {
    if (value && typeof value === 'object') {
      for (const [name, inner] of Object.entries(value)) [name, inner].forEach(visit);
    } else if (typeof value === 'string' && (value.length > 64 || value.includes('eyJ') || value === team || value.includes(`/${team}`))) {
      throw new CliError('The report of the spike holds a value that should not be published. Nothing was written.');
    }
  };
  visit(report);
  return `${JSON.stringify(report, null, 2)}\n`;
}
