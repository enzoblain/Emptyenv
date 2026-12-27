/** What Vercel would serve: the spike, the public site and its previews. */
import assert from 'node:assert/strict';
import { vercelSigner } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import type { SpikeReport } from '../deploy/report.ts';
import { authorizeTwice, sendUnchecked, type Stage } from '../../cli/shared/ledger.ts';

export const SITE = 'https://emptyenv-demo.vercel.app';
const ISSUER = 'https://oidc.vercel.com/my-team';
const UNIT = 10_000_000n;

/** A measurement that lets the deployment go on. */
export const GOOD: SpikeReport = {
  customAudience: 'yes',
  reexchange: 'no',
  platformToA: {
    tokenReturned: true,
    signatureValid: true,
    keyBits: 2048,
    lengthBytes: 1200,
    headerNames: ['alg', 'typ', 'kid'],
    claimNames: ['iss', 'aud', 'exp', 'nbf', 'iat', 'project_id', 'environment', 'act'],
    algorithm: 'RS256',
    issuerKind: 'team',
    issuerMatches: true,
    environment: 'production',
    audienceIsArray: false,
    lifetimeSeconds: 7200,
    notBeforeOffsetSeconds: 0,
    timesAreIntegers: true,
    depth: 2,
    hasEscapes: false,
  },
};

/** What the site was deployed with. */
export interface Deployed {
  project(name: string): any;
  stage(): Stage & { recipient: string };
  /** A file of the repository. */
  read(file: string): string;
}

/** The site looks for a transaction again when its answer was lost. */
const insist = <T>(send: () => Promise<T>): Promise<T> => send().catch(send);

/** Answers for each address. Payments really happen, on the testnet in memory. */
export class FakeSite {
  /** What the spike reports, run after run. The last one repeats. */
  reports: SpikeReport[] = [GOOD];
  measured = 0;
  paid = 0;
  /** Runs before each request, and with `sent` once a payment was made. */
  onRequest: (path: string) => void = () => {};
  /** Answers a request in place of the site, unless it returns nothing. */
  instead: (path: string) => Response | undefined = () => undefined;
  /** The temporary access opens the preview. */
  previewOpen = true;
  previewBroken = false;
  /** Hosts of the previews that were called. */
  asked: string[] = [];

  readonly #issuer = createTestIssuer({ projectId: 'prj_site', announce: () => {} });
  readonly #deployed: Deployed;
  /** Payments that the site authorized, by their sealed form. */
  readonly #sealed = new Map<string, () => Promise<{ hash?: string | undefined }>>();

  constructor(deployed: Deployed) {
    this.#deployed = deployed;
  }

  readonly fetch: typeof fetch = async (address, init = {}) => {
    const url = new URL(String(address));
    const headers = new Headers(init.headers);
    this.onRequest(url.pathname);
    if (url.pathname.endsWith('/jwks')) return Response.json(this.#issuer.keySet());
    if (url.pathname === '/api/token-spike') return this.instead(url.pathname) ?? this.#spike(url, headers);
    if (url.origin !== SITE) return this.#preview(url, headers);
    return this.instead(url.pathname) ?? this.#site(url.pathname, init);
  };

  /** A payment that the account refuses because a preview asks for it. */
  async refusedPayment(): Promise<{ result: string; hash?: string | undefined }> {
    const stage = this.#deployed.stage();
    const { bad, resources } = await authorizeTwice(stage, stage.recipient, UNIT / 10n, this.#signer('production'), this.#signer('preview'));
    return insist(sendUnchecked(stage, bad, resources));
  }

  #signer(environment: string) {
    return vercelSigner({ account: this.#deployed.stage().account, tokenSource: this.#issuer.tokenSource({ environment }) });
  }

  #spike(url: URL, headers: Headers): Response {
    assert.equal(url.host, 'emptyenv-token-spike.vercel.app');
    assert.equal(headers.get('authorization'), `Bearer ${this.#deployed.project('emptyenv-token-spike').env.SPIKE_ACCESS_KEY.value}`);
    assert.equal(headers.get('x-expected-issuer'), ISSUER);
    this.measured += 1;
    return Response.json(this.reports[Math.min(this.measured, this.reports.length) - 1]);
  }

  async #preview(url: URL, headers: Headers): Promise<Response> {
    const secret = headers.get('x-vercel-protection-bypass') ?? '';
    this.asked.push(url.host);
    if (this.previewBroken) return Response.json({ problem: { code: 'setup', message: 'a variable is missing' } }, { status: 503 });
    if (!this.previewOpen || !(secret in this.#deployed.project('emptyenv-demo').bypass)) return new Response('sign in', { status: 401 });
    assert.equal(url.pathname, '/api/attack/preview');
    const { result, hash } = await this.refusedPayment();
    return Response.json({ checks: [{ actual: result, evidence: { transaction: hash } }] });
  }

  async #site(path: string, init: RequestInit): Promise<Response> {
    const { account, recipient } = this.#deployed.stage();
    switch (path) {
      case '/':
        return new Response(`Identity tokens are issued by Vercel to this deployment. ${this.#deployed.read('demo/recorded.json')}`);
      case '/api/status':
        return Response.json({ account, recipient, issuer: ISSUER });
      case '/api/environment':
        return Response.json({ own: [{ name: 'EMPTYENV_ACCOUNT_ID' }], others: ['PATH'] });
      case '/api/payment':
        return Response.json({ payment: await this.#authorize() });
      case '/api/payment/send': {
        const { hash } = await this.#sealed.get(String(init.body))!();
        this.onRequest('sent');
        return Response.json({ checks: [{ actual: 'accepted', evidence: { transaction: hash } }] });
      }
    }
    return new Response(null, { status: 404 });
  }

  /** Authorizes a payment that, sent again, stays the same one. */
  async #authorize(): Promise<string> {
    const id = `sealed-${this.#sealed.size}`;
    const stage = this.#deployed.stage();
    const { good, resources } = await authorizeTwice(stage, stage.recipient, UNIT, this.#signer('production'), this.#signer('production'));
    const send = sendUnchecked(stage, good, resources);
    let result: { hash?: string | undefined } | undefined;
    this.#sealed.set(id, async () => {
      if (!result) {
        result = await insist(send);
        this.paid += 1;
      }
      return result;
    });
    return id;
  }
}
