import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Problem } from '../lib/types.ts';

/**
 * What happens to one request:
 * - `unreachable`: it never arrives at the site
 * - `lost`: the site does all its work, then the connection breaks
 * - `silent`: the site does all its work, and its answer never comes
 * - `timeout`: the site does all its work, and the host answers in its place
 * - a problem: it never arrives at the site, and this is the answer
 */
export type Fault = 'unreachable' | 'lost' | 'silent' | 'timeout' | Problem;

/**
 * A connection between a browser and the site that breaks on command. It also
 * gives its visitor an address, so that each test has its own usage limits.
 */
export class Relay {
  /** Every POST that the browser sent, in order. */
  readonly posts: { path: string; body: string }[] = [];
  /** The browser refuses the page its storage, from before the page's own code. */
  blocksStorage = false;
  #working = 0;
  readonly #faults = new Map<string, Fault>();
  readonly #server = createServer((asked, answer) => void this.#pass(asked, answer).catch(() => answer.destroy()));
  readonly #site: string;
  readonly #visitor: string;

  private constructor(site: string, visitor: string) {
    this.#site = site;
    this.#visitor = visitor;
  }

  static async open(site: string, visitor: string): Promise<Relay> {
    const relay = new Relay(site, visitor);
    await new Promise<void>((resolve) => relay.#server.listen(0, '127.0.0.1', resolve));
    return relay;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** Applies a fault to the next POST to `path`, and to that one only. */
  breakNext(path: string, fault: Fault): void {
    this.#faults.set(path, fault);
  }

  /** Bodies of the requests that reached `path`. */
  bodies(path: string): string[] {
    return this.posts.filter((post) => post.path === path).map(({ body }) => body);
  }

  /** The site is done with every request, also those that the browser gave up. */
  get idle(): boolean {
    return this.#working === 0;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  async #pass(asked: IncomingMessage, answer: ServerResponse): Promise<void> {
    const path = asked.url!;
    const body = await read(asked);
    let fault: Fault | undefined;
    if (asked.method === 'POST') {
      this.posts.push({ path, body: body.toString() });
      fault = this.#faults.get(path);
      this.#faults.delete(path);
    }
    if (fault === 'unreachable') return void answer.destroy();
    if (typeof fault === 'object') {
      return void answer.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ problem: fault }));
    }
    if (this.blocksStorage) delete asked.headers['accept-encoding'];
    const { status, headers, content: sent } = await this.#ask(asked, body);
    const content = this.blocksStorage && headers['content-type']?.startsWith('text/html') ? withoutStorage(sent) : sent;
    if (content !== sent) delete headers['content-length'];
    if (fault === 'lost') return void answer.destroy();
    if (fault === 'silent') return;
    // Chrome repeats a request by itself when a connection that it used before breaks.
    answer.shouldKeepAlive = false;
    if (fault === 'timeout') answer.writeHead(504, { 'content-type': 'text/plain' }).end('FUNCTION_INVOCATION_TIMEOUT');
    else answer.writeHead(status, headers).end(content);
  }

  #ask({ url, method, headers }: IncomingMessage, body: Buffer) {
    this.#working += 1;
    return new Promise<{ status: number; headers: IncomingMessage['headers']; content: Buffer }>((resolve, reject) => {
      const sent = request(new URL(url!, this.#site), { method, headers: { ...headers, connection: 'close', 'x-real-ip': this.#visitor } });
      sent.once('error', reject).once('response', (answer) => {
        const { connection: _, 'transfer-encoding': __, ...kept } = answer.headers;
        read(answer).then((content) => resolve({ status: answer.statusCode!, headers: kept, content }), reject);
      });
      sent.end(body);
    }).finally(() => (this.#working -= 1));
  }
}

/** What a browser does when its settings block the data of sites. */
function withoutStorage(page: Buffer): Buffer {
  const script = "Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } })";
  return Buffer.from(page.toString().replace('<head>', `<head><script>${script}</script>`));
}

async function read(message: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
