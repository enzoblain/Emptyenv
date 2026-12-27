import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chooseBrowser, openTestBrowser, type TestBrowser } from '../../cli/test/browser.ts';
import { Relay } from './relay.ts';

const FOLDER = fileURLToPath(new URL('..', import.meta.url));
const NEXT = fileURLToPath(new URL('dist/bin/next', import.meta.resolve('next/package.json')));
const { path: chrome, skip } = chooseBrowser();
const inChrome = { skip };
const AUTHORIZE = '/api/payment';
const SEND = '/api/payment/send';
const SEND_BUTTON = /^Send 1 test XLM/;
const CHECK_BUTTON = /^Check the pending payment/;
const SECOND_TAB = 'window.second';
/** The error of the payment step. */
const ALERT = "document.querySelector('[aria-labelledby=pay] [role=alert]')";
const temporary = mkdtempSync(join(tmpdir(), 'emptyenv-site-test-'));
const keysFile = join(temporary, 'keys.json');

let server: ChildProcess;
let output = '';
let url = '';
let secrets: string[];
let visitors = 0;

/** The built site, on a testnet in memory. */
before(async () => {
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
  const built = spawnSync(process.execPath, [NEXT, 'build'], { cwd: FOLDER, env, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  server = spawn(
    process.execPath,
    ['--import', import.meta.resolve('./offline.ts'), NEXT, 'start', '--port', '0', '--hostname', '127.0.0.1'],
    { cwd: FOLDER, env: { ...env, KEYS_FILE: keysFile }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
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

test('the page names the owner: the emergency stop, and what a stolen passkey can do', async () => {
  // React separates pieces of text with comments.
  const html = (await (await fetch(url)).text()).replaceAll('<!-- -->', '');
  const { groups } = /the owner pauses every payment with a passkey, as in <a href="[^"]*\/tx\/(?<pause>\w{64})"[^>]*>.*?<\/a>(?<how>[^<]*)</.exec(html)!;
  assert.match(groups!.how!, /another test account, approved with a virtual passkey/);
  const listed = readFileSync(new URL('../../docs/testnet.md', import.meta.url), 'utf8');
  assert.match(listed, new RegExp(`with the passkey \\| \\[paused\\]\\([^)]*${groups!.pause}\\)`));
  assert.match(html.slice(html.indexOf('What this does not protect')), /<li>A stolen passkey can withdraw everything/);
});

test('nothing is wider than the page, on a small phone and on a desktop', inChrome, async (t) => {
  const { browser } = await visit(t);
  for (const width of [320, 1280]) {
    await browser.resize(width);
    await until(browser, `innerWidth === ${width}`);
    // Less than the width where the scroll bar takes room, as on Linux.
    const [content, visible] = (await browser.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')) as number[];
    assert.equal(content, visible, `at ${width} px`);
  }
});

test('a visitor goes through the four steps in a browser', inChrome, async () => {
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

test('a payment whose answer is lost is found again after a reload, not repeated', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  relay.breakNext(SEND, 'lost');
  await click(browser, SEND_BUTTON);
  await until(browser, `${says('This site could not be reached')} && ${button(CHECK_BUTTON)}`);
  assert.equal(await paid(), 1, 'the payment was made, and the visitor does not know it');

  await reload(browser);
  await until(browser, `${says('Checking it never pays twice')} && ${button(CHECK_BUTTON)}`);
  await click(browser, CHECK_BUTTON);
  await until(browser, `${says('It was not made twice')} && ${button(SEND_BUTTON)}`);
  await assertOnePayment(relay, paid);
});

test('an error is shown, and the same button then works', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  relay.breakNext(AUTHORIZE, 'unreachable');
  await click(browser, SEND_BUTTON);
  await until(browser, `${ALERT}?.innerText.includes('Check the connection, then try again.') && ${button(SEND_BUTTON)}`);
  assert.equal(await paid(), 0);
  assert.deepEqual(relay.bodies(SEND), []);

  await click(browser, SEND_BUTTON);
  await until(browser, `${says('Accepted, as expected')} && !${ALERT}`);
  assert.equal(await paid(), 1);
});

test('a kept payment that the site refuses for good is dropped, with the reason', inChrome, async (t) => {
  const { browser, paid } = await visit(t);
  await browser.evaluate("sessionStorage.setItem('emptyenv.payment', 'AAAA')");
  await reload(browser);
  await until(browser, button(CHECK_BUTTON));
  await click(browser, CHECK_BUTTON);
  await until(browser, `${ALERT}?.innerText.includes('Look for it on the account page') && ${button(SEND_BUTTON)}`);
  assert.equal(await paid(), 0);
});

test('a reload while the payment is being made does not make another', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  relay.breakNext(SEND, 'silent');
  await click(browser, SEND_BUTTON);
  await until(browser, button(/^Paying/));
  await waitFor(() => relay.bodies(SEND).length === 1, 'the payment is sent');

  await reload(browser);
  await until(browser, button(CHECK_BUTTON));
  await click(browser, CHECK_BUTTON, 3);
  await until(browser, `${says('Accepted, as expected')} && ${button(SEND_BUTTON)}`);
  await assertOnePayment(relay, paid);
});

test('an unknown result keeps the payment until its result is known', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  relay.breakNext(SEND, 'timeout');
  await click(browser, SEND_BUTTON);
  // Twice: a check without a result keeps it too.
  for (const sent of [1, 2]) {
    await waitFor(() => relay.bodies(SEND).length === sent, `the payment is sent (${sent})`);
    await until(browser, `${ALERT}?.innerText.includes('did not finish in time') && ${button(CHECK_BUTTON)}`);
    assert.equal(await browser.evaluate("sessionStorage.getItem('emptyenv.payment')"), relay.bodies(SEND)[0]);
    if (sent === 1) relay.breakNext(SEND, 'timeout');
    await click(browser, CHECK_BUTTON);
  }
  await until(browser, `${says('It was not made twice')} && ${button(SEND_BUTTON)}`);
  await assertOnePayment(relay, paid);
});

test('a problem that leaves the payment valid keeps it', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  let label = SEND_BUTTON;
  for (const code of ['limit', 'fees', 'funds', 'setup', 'wrong-place'] as const) {
    relay.breakNext(SEND, { code, message: `the problem ${code}` });
    await click(browser, label);
    await until(browser, `${ALERT}?.innerText.includes('the problem ${code}') && ${button(CHECK_BUTTON)}`);
    label = CHECK_BUTTON;
  }
  await click(browser, CHECK_BUTTON);
  await until(browser, `${says('Accepted, as expected')} && ${button(SEND_BUTTON)}`);
  await assertOnePayment(relay, paid);
});

test('without storage the page works, and sends no payment that it could not follow', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  const refused = `${ALERT}?.innerText.includes('Nothing was sent. This browser does not let the site keep') && ${button(SEND_BUTTON)}`;
  // Full: it can be read, not written.
  await browser.evaluate("Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }");
  await click(browser, SEND_BUTTON);
  await until(browser, refused);

  relay.blocksStorage = true;
  await reload(browser);
  assert.equal(await browser.evaluate("(() => { try { return sessionStorage.length; } catch ({ name }) { return name; } })()"), 'SecurityError');
  await until(browser, button(SEND_BUTTON));
  await click(browser, SEND_BUTTON);
  await until(browser, refused);
  await click(browser, /^Pay from/);
  await until(browser, "document.body.innerText.includes('Refused, as expected')");
  assert.deepEqual(relay.bodies(SEND), []);
  assert.equal(await paid(), 0);
});

// Expected with two tabs: each keeps its own payment (sessionStorage). A copy of
// a tab copies its pending payment too, so both follow the same one. A tab
// opened on its own knows nothing of the first: it offers a payment, makes none
// by itself, and a click there is a new request of the visitor.
test('a copied tab follows the same payment, and both tabs together pay once', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  relay.breakNext(SEND, 'lost');
  await click(browser, SEND_BUTTON);
  await until(browser, button(CHECK_BUTTON));

  await browser.evaluate("void (window.second = window.open(location.href))");
  await until(browser, button(CHECK_BUTTON, SECOND_TAB));
  await browser.evaluate(`${press(CHECK_BUTTON)}; ${press(CHECK_BUTTON, SECOND_TAB)}`);
  for (const tab of ['window', SECOND_TAB]) {
    await until(browser, `${says('It was not made twice', tab)} && ${button(SEND_BUTTON, tab)}`);
  }
  assert.equal(relay.bodies(SEND).length, 3);
  await assertOnePayment(relay, paid);
});

test('a second tab pays only when asked, and leaves the pending payment of the first', inChrome, async (t) => {
  const { browser, relay, paid } = await visit(t);
  await browser.evaluate("void (window.second = window.open(location.href))");
  await until(browser, button(SEND_BUTTON, SECOND_TAB));
  relay.breakNext(SEND, 'lost');
  await click(browser, SEND_BUTTON);
  await until(browser, button(CHECK_BUTTON));
  assert.equal(await paid(), 1);

  await browser.evaluate(press(SEND_BUTTON, SECOND_TAB));
  await until(browser, says('Accepted, as expected', SECOND_TAB));
  assert.equal(await paid(), 2, 'one for each request');
  await click(browser, CHECK_BUTTON);
  await until(browser, says('It was not made twice'));
  assert.equal(await paid(), 2);
  assert.equal(relay.bodies(AUTHORIZE).length, 2);
  assert.equal(new Set(relay.bodies(SEND)).size, 2);
});

/** Opens the site as a new visitor, through a connection that can break. */
async function visit(t: TestContext) {
  const relay = await Relay.open(url, `192.0.2.${(visitors += 1)}`);
  t.after(() => relay.close());
  const browser = await openTestBrowser(chrome!, relay.url);
  t.after(() => browser.close());
  await until(browser, button(SEND_BUTTON));
  const before = await paidToday();
  return { browser, relay, paid: async () => (await paidToday()) - before };
}

/** Whole units that left the account today, asked to the testnet in memory. */
async function paidToday(): Promise<number> {
  const answer = once(server, 'message');
  server.send('paid today?');
  return (await answer)[0] as number;
}

async function assertOnePayment(relay: Relay, paid: () => Promise<number>): Promise<void> {
  // The browser can leave before the site has finished.
  await waitFor(() => relay.idle, 'the site answers every request');
  assert.equal(await paid(), 1);
  assert.equal(relay.bodies(AUTHORIZE).length, 1, 'authorized once');
  assert.equal(new Set(relay.bodies(SEND)).size, 1, 'always the same payment');
}

/** Reloads the page. What is awaited next cannot be seen in the old one. */
async function reload(browser: TestBrowser): Promise<void> {
  await browser.evaluate('window.old = true; location.reload()');
  await until(browser, '!window.old');
}

/** Expression: the payment step of a tab has this text. */
function says(text: string, tab = 'window'): string {
  return `${tab}.document.querySelector('[aria-labelledby=pay]')?.innerText.includes(${JSON.stringify(text)})`;
}

/** Expression: the button of a tab with this label. */
function button(label: RegExp, tab = 'window'): string {
  return `[...${tab}.document.querySelectorAll('button')].find(({ textContent }) => ${label}.test(textContent))`;
}

function press(label: RegExp, tab = 'window'): string {
  return `${button(label, tab)}.click()`;
}

async function click(browser: TestBrowser, label: RegExp, times = 1): Promise<void> {
  await browser.evaluate(`(() => {
    const button = ${button(label)};
    for (let click = 0; click < ${times}; click += 1) button.click();
  })()`);
}

async function until(browser: TestBrowser, condition: string): Promise<void> {
  const seen = () => browser.evaluate(`Boolean(${condition})`).then(Boolean, () => false);
  await waitFor(seen, condition, () => browser.evaluate('document.body.innerText'));
}

async function waitFor(isTrue: () => boolean | Promise<boolean>, what: string, details: () => unknown = () => ''): Promise<void> {
  for (let tries = 0; !(await isTrue()); tries += 1) {
    if (tries === 200) assert.fail(`never true: ${what}\n${await details()}\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
