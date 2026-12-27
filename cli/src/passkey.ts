import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CliError } from './failure.ts';
import {
  type Assertion,
  isApprovedBy,
  type Owner,
  pointFromSpki,
  type Request,
  signatureFromDer,
} from './owner.ts';
import { passkeyHtml } from './passkey-html.ts';

const ANSWER_TIMEOUT_MS = 5 * 60_000;
/** Shorter than any proxy or browser limit; the page asks again. */
const POLL_MS = 25_000;
const MAX_BODY = 16_384;
const PORT_ATTEMPTS = 10;
/** What a computer without IPv6 answers for ::1. */
const NO_IPV6 = ['EADDRNOTAVAIL', 'EAFNOSUPPORT'];

interface Step {
  id: number;
  type: 'create' | 'approve' | 'wait' | 'done';
  title: string;
  text?: string;
  details?: [string, string][];
  /** Label of the button. Without one, the page only informs. */
  action?: string;
  name?: string;
  challenge?: string;
  credentialId?: string | undefined;
}

/**
 * A page on this computer where the owner uses a passkey. One page serves all
 * the steps of a command.
 *
 * Passkeys belong to a site, here `localhost`: another local page could also
 * ask for this passkey, but never use it without the owner's approval.
 */
export class PasskeyPage {
  #servers: Server[] = [];
  #port = 0;
  readonly #open: (url: string) => void;
  /** Stops other local pages and programs from finding this one. */
  readonly #path = `/${randomBytes(16).toString('hex')}/`;
  #step: Step = { id: 0, type: 'wait', title: '' };
  #changed = Promise.withResolvers<void>();
  #answer: PromiseWithResolvers<Record<string, unknown>> | undefined;
  #opened = false;
  readonly #finished = Promise.withResolvers<void>();

  /** @param open - shows the address to the owner; opens a browser by default */
  constructor(open: (url: string) => void = openBrowser) {
    this.#open = open;
  }

  /** Creates a passkey and returns what identifies it. */
  async create(name: string): Promise<{ publicKey: Uint8Array; credentialId: string }> {
    const answer = await this.#ask({
      type: 'create',
      title: 'Create the owner passkey',
      text: 'This passkey will control the account: its rules, the kill switch and every withdrawal. If it is lost, nobody can recover the money, so save it where it is synced.',
      details: [['Passkey name', name]],
      action: 'Create passkey',
      name,
    });
    return { publicKey: pointFromSpki(bytes(answer.publicKey)), credentialId: text(answer.credentialId) };
  }

  /** Asks the owner to approve one call. */
  async approve(callHash: Uint8Array, { title, details }: Request, credentialId?: string): Promise<Assertion> {
    const answer = await this.#ask({
      type: 'approve',
      title,
      details,
      action: 'Approve with passkey',
      challenge: Buffer.from(callHash).toString('base64url'),
      credentialId,
    });
    return {
      authenticatorData: bytes(answer.authenticatorData),
      clientData: bytes(answer.clientData),
      signature: signatureFromDer(bytes(answer.signature)),
    };
  }

  /** Shows the last step and stops serving the page. */
  async close(message: string): Promise<void> {
    if (!this.#opened) return;
    this.#answer?.reject(new CliError('The passkey page was closed.'));
    this.#show({ type: 'done', title: message, text: 'Close this tab and go back to the terminal.' });
    // The page asks for it by itself, unless its tab was closed.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.#finished.promise,
      new Promise((resolve) => (timer = setTimeout(resolve, 2_000))),
    ]);
    clearTimeout(timer);
    this.#stopServing();
  }

  /**
   * Takes one port on both addresses that `localhost` can mean. On 127.0.0.1
   * alone, another program could take the port on ::1, which macOS tries first,
   * and answer in this page's place.
   */
  async #serve(): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        this.#port = await this.#listen('127.0.0.1', 0);
        await this.#listen('::1', this.#port);
        return;
      } catch (error) {
        const { code = '' } = error as NodeJS.ErrnoException;
        if (this.#servers.length > 0 && NO_IPV6.includes(code)) return;
        this.#stopServing();
        if (code !== 'EADDRINUSE' || attempt === PORT_ATTEMPTS) throw error;
      }
    }
  }

  /** @returns the port, chosen by the system if `port` is 0 */
  async #listen(host: string, port: number): Promise<number> {
    const server = createServer((request, response) => {
      this.#handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(400);
        response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(port, host, resolve);
    });
    this.#servers.push(server);
    return (server.address() as AddressInfo).port;
  }

  #stopServing(): void {
    for (const server of this.#servers.splice(0)) {
      server.close();
      server.closeAllConnections();
    }
  }

  async #ask(step: Omit<Step, 'id'>): Promise<Record<string, unknown>> {
    if (!this.#opened) {
      await this.#serve();
      this.#opened = true;
      this.#open(`${this.#origin}${this.#path}`);
    }
    this.#answer = Promise.withResolvers();
    this.#show(step);
    const timer = setTimeout(
      () => this.#answer?.reject(new CliError('No answer from the passkey page after five minutes. Run the command again.')),
      ANSWER_TIMEOUT_MS,
    );
    try {
      const answer = await this.#answer.promise;
      if (answer.rejected) throw new CliError('Rejected on the passkey page. This action was not done.');
      return (answer.result ?? {}) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
      this.#answer = undefined;
      this.#show({ type: 'wait', title: 'Working in the terminal…', text: 'Keep this tab open: another approval may follow.' });
    }
  }

  /** `localhost` and not an IP address: a passkey needs a domain name. */
  get #origin(): string {
    return `http://localhost:${this.#port}`;
  }

  #show(step: Omit<Step, 'id'>): void {
    this.#step = { ...step, id: this.#step.id + 1 };
    this.#changed.resolve();
    this.#changed = Promise.withResolvers();
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.#origin);
    // Another site could point its own domain name at this port.
    if (`http://${request.headers.host}` !== this.#origin || !url.pathname.startsWith(this.#path)) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader('cache-control', 'no-store');
    response.setHeader('referrer-policy', 'no-referrer');
    const route = `${request.method} ${url.pathname.slice(this.#path.length)}`;
    if (route === 'GET ') {
      const nonce = randomBytes(16).toString('base64');
      response
        .writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        })
        .end(passkeyHtml(nonce));
    } else if (route === 'GET step') {
      if (this.#step.id <= Number(url.searchParams.get('after'))) {
        await Promise.race([
          this.#changed.promise,
          new Promise((resolve) => setTimeout(resolve, POLL_MS).unref()),
        ]);
      }
      if (this.#step.id <= Number(url.searchParams.get('after'))) response.writeHead(204).end();
      else {
        const { type } = this.#step;
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(this.#step), () => {
          if (type === 'done') this.#finished.resolve();
        });
      }
    } else if (route === 'POST answer' && request.headers.origin === this.#origin) {
      const answer = JSON.parse(await readBody(request)) as Record<string, unknown>;
      // An answer to an earlier step must not approve the current one.
      const accepted = answer.step === this.#step.id && this.#answer !== undefined;
      if (accepted) this.#answer?.resolve(answer);
      response.writeHead(accepted ? 204 : 409).end();
    } else {
      response.writeHead(404).end();
    }
  }
}

/** The owner's passkey, used through a {@link PasskeyPage}. */
export class PasskeyOwner implements Owner {
  readonly publicKey: Uint8Array;
  readonly credentialId: string | undefined;
  readonly #page: PasskeyPage;

  constructor(page: PasskeyPage, publicKey: Uint8Array, credentialId?: string) {
    this.#page = page;
    this.publicKey = publicKey;
    this.credentialId = credentialId;
  }

  async approve(callHash: Uint8Array, request: Request): Promise<Assertion> {
    const assertion = await this.#page.approve(callHash, request, this.credentialId);
    if (!isApprovedBy(this.publicKey, assertion)) {
      throw new CliError("This passkey is not the account's owner. Run the command again and choose the one created with the account.");
    }
    return assertion;
  }
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) {
    throw new CliError('The passkey page sent an incomplete answer. Run the command again.');
  }
  return value;
}

function bytes(value: unknown): Uint8Array {
  return new Uint8Array(Buffer.from(text(value), 'base64url'));
}

async function readBody(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk;
    if (body.length > MAX_BODY) throw new Error('too long');
  }
  return body;
}

function openBrowser(url: string): void {
  console.error(`Continue in your browser: ${url}`);
  const command = { darwin: 'open', linux: 'xdg-open' }[process.platform as string];
  // The address is printed above, so a missing browser is not an error.
  if (command) spawn(command, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
