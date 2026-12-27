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

/** Path of an installed Chrome, or undefined. */
export function findChrome(): string | undefined {
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  const cached = existsSync(cache)
    ? readdirSync(cache)
        .filter((name) => name.startsWith('chromium_headless_shell'))
        .map((name) => join(cache, name, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'))
    : [];
  return [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...cached,
  ].find((path) => path && existsSync(path));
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
