/** The account that the demo attacks, and how each attempt on it is reported. */
import type { xdr } from '@stellar/stellar-sdk';
import { type AccountSigner, type TokenSource, vercelSigner } from 'emptyenv';
import type { TestIssuer } from 'emptyenv/testing';
import { type Outcome, simulate, type Stage, transferArgs } from '../../cli/shared/ledger.ts';
import { patiently } from '../../cli/shared/patiently.ts';
import { transactionLink } from '../../cli/src/explorer.ts';
import type { Owner } from '../../cli/src/owner.ts';
import type { Report } from './report.ts';

export const PROJECT = 'prj_emptyenv_demo';
export const XLM = 10_000_000n;
export const FUNDS = 10n * XLM;
export const DAILY_CAP = 5n * XLM;
const SIMULATED = 'simulation: testnet ran the contract, nothing was sent';

/** A call to try. By default, a payment of 1 XLM to the allowed recipient. */
export interface Attempt {
  from: AccountSigner;
  contract?: string;
  functionName?: string;
  args?: xdr.ScVal[];
}

/** One run of the demo, once its account exists. */
export class Scene {
  readonly report: Report;
  readonly stage: Stage;
  /** Stands in for Vercel. */
  readonly issuer: TestIssuer;
  /** Stands in for the owner's passkey. */
  readonly owner: Owner;
  /** The only allowed recipient. */
  readonly shop: string;
  /** Correct tokens of the production deployment. */
  readonly production: TokenSource;

  constructor(report: Report, stage: Stage, { issuer, owner, shop }: { issuer: TestIssuer; owner: Owner; shop: string }) {
    this.report = report;
    this.stage = stage;
    this.issuer = issuer;
    this.owner = owner;
    this.shop = shop;
    this.production = issuer.tokenSource();
  }

  say(line: string): void {
    this.report.say(line);
  }

  /** Repeats `work` while testnet is slow, and says so. */
  patient<T>(what: string, work: () => Promise<T>): Promise<T> {
    return patiently(what, work, (line) => this.say(line));
  }

  /** The server's signer, with tokens from this source. */
  withToken(tokenSource: TokenSource): AccountSigner {
    return vercelSigner({ account: this.stage.account, tokenSource });
  }

  /** Reports a transaction that was really sent. */
  sent(title: string, expected: string, { result, because, hash }: Outcome): void {
    this.report.case({
      title,
      expected,
      actual: result,
      because,
      evidence: hash ? `${result === 'accepted' ? '' : 'failed transaction '}${transactionLink(hash)}` : 'none',
    });
  }

  /** Tries a call that is only simulated. */
  async tried(title: string, expected: string, attempt: Attempt): Promise<void> {
    const { from, contract = this.stage.token, functionName = 'transfer', args = transferArgs(this.stage, this.shop, XLM) } = attempt;
    const { result, because } = await this.patient(`simulate: ${title}`, () =>
      simulate(this.stage, from, contract, functionName, args),
    );
    this.report.case({ title, expected, actual: result, because, evidence: SIMULATED });
  }
}
