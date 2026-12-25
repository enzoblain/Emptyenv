import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChrome, openTestBrowser, type TestBrowser } from '../../cli/test/browser.ts';

const FOLDER = fileURLToPath(new URL('..', import.meta.url));
const NEXT = fileURLToPath(new URL('dist/bin/next', import.meta.resolve('next/package.json')));
const chrome = findChrome();
const temporary = mkdtempSync(join(tmpdir(), 'emptyenv-site-test-'));
const keysFile = join(temporary, 'keys.json');

let server: ChildProcess;
let output = '';
let url = '';
let secrets: string[];

/** The built site, on a testnet in memory. */
before(async () => {
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
  const built = spawnSync(process.execPath, [NEXT, 'build'], { cwd: FOLDER, env, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  server = spawn(
    process.execPath,
    ['--import', import.meta.resolve('./offline.ts'), NEXT, 'start', '--port', '0', '--hostname', '127.0.0.1'],
    { cwd: FOLDER, env: { ...env, KEYS_FILE: keysFile }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  for (const stream of [server.stdout!, server.stderr!]) stream.on('data', (chunk) => (output += chunk));
  for (let tries = 0; !/Ready/.test(output); tries += 1) {
    assert.ok(tries < 300 && server.exitCode === null, output);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  url = /http:\/\/127\.0\.0\.1:\d+/.exec(output)![0];
  const { FEE_PAYER_SECRET_KEY, EMPTYENV_TEST_ISSUER_KEY } = JSON.parse(readFileSync(keysFile, 'utf8')) as Record<string, string>;
  secrets = [FEE_PAYER_SECRET_KEY!, EMPTYENV_TEST_ISSUER_KEY!];
});

after(() => {
  server?.kill();
  rmSync(temporary, { recursive: true, force: true });
});

test('the files sent to the browser hold no server code and no secret name', () => {
  const folder = join(FOLDER, '.next/static');
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  assert.ok(files.length > 0);
  for (const { parentPath, name } of files) {
    const text = readFileSync(join(parentPath, name), 'latin1');
    assert.doesNotMatch(text, /FEE_PAYER_SECRET_KEY|EMPTYENV_TEST_ISSUER_KEY|TEST ISSUER|sorobanCredentials|privateEncrypt/, name);
  }
});

test('the page says first that its tokens are test tokens', async () => {
  const html = await (await fetch(url)).text();
  const banner = html.indexOf('Test tokens, not from Vercel');
  assert.ok(banner > 0 && banner < html.indexOf('<h1'));
  assert.equal(html.includes('FEE_PAYER_SECRET_KEY'), false);
});

test('a visitor goes through the four steps in a browser', { skip: !chrome && 'no Chrome: set CHROME_PATH' }, async () => {
  const browser = await openTestBrowser(chrome!, url);
  try {
    await until(browser, "document.querySelector('.facts')?.innerText.includes('0 of 10.5 test XLM')");
    // A nervous visitor.
    await click(browser, /^Send 1 test XLM/, 3);
    await until(browser, "document.querySelector('[aria-labelledby=pay]').innerText.includes('Accepted, as expected')");
    await until(browser, "document.querySelector('.facts').innerText.includes('1 of 10.5 test XLM')");
    await click(browser, /^Steal/);
    await click(browser, /^Replay/);
    await click(browser, /^Pay from/);
    await until(browser, "document.body.innerText.match(/Refused, as expected/g)?.length === 8");
    const text = String(await browser.evaluate('document.documentElement.outerHTML'));
    assert.doesNotMatch(text, /Not as expected/);
    for (const secret of secrets) assert.ok(!text.includes(secret) && !output.includes(secret));
    assert.doesNotMatch(text + output, /eyJ/);
    assert.equal(await browser.evaluate("sessionStorage.getItem('emptyenv.payment')"), null);
  } finally {
    await browser.close();
  }
});

async function click(browser: TestBrowser, label: RegExp, times = 1): Promise<void> {
  await browser.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(({ textContent }) => ${label}.test(textContent));
    for (let click = 0; click < ${times}; click += 1) button.click();
  })()`);
}

async function until(browser: TestBrowser, condition: string): Promise<void> {
  for (let tries = 0; !(await browser.evaluate(`Boolean(${condition})`).catch(() => false)); tries += 1) {
    if (tries === 200) assert.fail(`never true: ${condition}\n${await browser.evaluate('document.body.innerText')}\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
