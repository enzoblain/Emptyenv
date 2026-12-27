import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** A headless Chrome with a virtual passkey device: no person, real WebAuthn. */
export interface TestBrowser {
  evaluate(expression: string): Promise<unknown>;
  /** Gives the page this width, in CSS pixels. */
  resize(width: number): Promise<unknown>;
  /** Presses the page's main button each time a new step appears. */
  confirmEveryStep(): () => void;
  close(): Promise<void>;
}

/** Where a browser can be. Replaced in the tests of the choice itself. */
const PLACES = {
  installed: ['/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  /** Playwright's own Chromium on a Mac, left there by another project. */
  playwright: join(homedir(), 'Library/Caches/ms-playwright'),
};

/**
 * Chooses the browser of every test that needs one, and says which. The first
 * of these is used:
 * 1. the path in `CHROME_PATH`;
 * 2. an installed Google Chrome;
 * 3. the newest headless Chromium in Playwright's cache (Mac with Apple silicon).
 *
 * @returns its path, or why the tests that need one are skipped
 * @throws {Error} if `CHROME_PATH` names no file: another browser is never used
 *   in its place
 */
export function chooseBrowser(
  say: (line: string) => void = console.log,
  named = process.env.CHROME_PATH,
  { installed, playwright } = PLACES,
): { path: string; skip: false } | { path: undefined; skip: string } {
  if (named && !existsSync(named)) throw new Error(`CHROME_PATH names no file: ${named}`);
  const build = (name: string) => Number(name.split('-')[1]);
  const cached = (existsSync(playwright) ? readdirSync(playwright) : [])
    .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => build(b) - build(a))
    .map((name) => join(playwright, name, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'));
  for (const [origin, paths] of [
    ['CHROME_PATH', named ? [named] : []],
    ['installed Chrome', installed],
    ["Chromium of Playwright's cache", cached],
  ] as const) {
    const path = paths.find((one) => existsSync(one));
    if (path) {
      say(`Browser of the tests: ${origin}, ${path}`);
      return { path, skip: false };
    }
  }
  return { path: undefined, skip: "no browser: CHROME_PATH is not set, and neither Chrome nor Playwright's Chromium is installed" };
}

/** Opens `url` in a new browser that holds an empty virtual passkey device. */
export async function openTestBrowser(chrome: string, url: string): Promise<TestBrowser> {
  const profile = mkdtempSync(join(tmpdir(), 'emptyenv-chrome-'));
  const child = spawn(
    chrome,
    ['--headless', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const endpoint = await new Promise<string>((resolve, reject) => {
    let output = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      const found = /ws:\/\/\S+/.exec(output);
      if (found) resolve(found[0]);
    });
    child.once('error', reject).once('exit', () => reject(new Error(`Chrome stopped: ${output}`)));
  });

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  const waiting = new Map<number, PromiseWithResolvers<Record<string, any>>>();
  socket.addEventListener('message', ({ data }) => {
    const { id, result, error } = JSON.parse(String(data));
    if (error) waiting.get(id)?.reject(new Error(error.message));
    else waiting.get(id)?.resolve(result);
  });
  let lastId = 0;
  const send = (method: string, params: object = {}, sessionId?: string) => {
    const answer = Promise.withResolvers<Record<string, any>>();
    waiting.set((lastId += 1), answer);
    socket.send(JSON.stringify({ id: lastId, method, params, sessionId }));
    return answer.promise;
  };

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('WebAuthn.enable', {}, sessionId);
  await send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
    sessionId,
  );
  await send('Page.navigate', { url }, sessionId);

  const evaluate = async (expression: string) => {
    const { result } = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      sessionId,
    );
    return result.value;
  };
  return {
    evaluate,
    resize: (width) =>
      send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId),
    confirmEveryStep() {
      const timer = setInterval(() => {
        evaluate(`(() => {
          const button = document.getElementById('confirm');
          if (button?.offsetParent && !button.hasAttribute('aria-disabled')) button.click();
        })()`).catch(() => {});
      }, 200);
      return () => clearInterval(timer);
    },
    async close() {
      socket.close();
      child.kill();
      await exited;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
