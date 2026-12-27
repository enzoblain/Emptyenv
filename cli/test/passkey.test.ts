import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { createServer, Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, mock, test } from 'node:test';
import { type Assertion, isApprovedBy } from '../src/owner.ts';
import { PasskeyOwner, PasskeyPage } from '../src/passkey.ts';
import { findChrome, openTestBrowser } from './browser.ts';

const REQUEST = { title: 'Pause server payments', details: [['Account', 'C<b>ABC</b>']] as [string, string][] };
const HASH = createHash('sha256').update('call').digest();

// Some containers have no ::1. CI has it.
const onIpv6 = { skip: !Object.values(networkInterfaces()).flat().some((one) => one?.address === '::1') && 'no IPv6 here' };
const pages: PasskeyPage[] = [];
const servers: Server[] = [];
// Also after a failure: an open server would keep the test run alive.
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close('Stopped')));
  for (const server of servers.splice(0)) server.close();
});

/** Opens a page without a browser and starts one request on it. */
async function openPage<T = Assertion>(ask = (page: PasskeyPage) => page.approve(HASH, REQUEST) as Promise<T>) {
  const opened = Promise.withResolvers<string>();
  const page = new PasskeyPage(opened.resolve);
  pages.push(page);
  const answer = ask(page);
  // Fails too if the page cannot open: its address then never comes.
  answer.catch(opened.reject);
  const url = await opened.promise;
  return { page, answer, url, origin: new URL(url).origin };
}

const openCreation = () => openPage((page) => page.create('Emptyenv prj_test'));

/** Asks one address for the page, under the name that a browser would send. */
const statusAt = (address: string, url: string, host = new URL(url).host) =>
  new Promise<number | undefined>((resolve, reject) => {
    const { port, pathname } = new URL(url);
    request({ host: address, port, path: pathname, headers: { host } }, (response) => resolve(response.resume().statusCode))
      .on('error', reject)
      .end();
  });

/** Runs `before` ahead of each attempt to listen on ::1. */
function beforeIpv6(before: (server: Server, port: number) => boolean | Promise<boolean>) {
  const { listen } = Server.prototype as unknown as { listen: (this: Server, ...args: unknown[]) => Server };
  return mock.method(Server.prototype, 'listen', function (this: Server, ...args: unknown[]) {
    servers.push(this);
    if (args[1] !== '::1') return listen.apply(this, args);
    void Promise.resolve(before(this, args[0] as number)).then((goOn) => goOn && listen.apply(this, args));
    return this;
  } as never);
}

const post = (url: string, origin: string, body: object) =>
  fetch(`${url}answer`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });

test('the page only answers itself', async () => {
  const { answer, url, origin } = await openPage();
  assert.equal((await fetch(origin)).status, 404);
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await post(url, 'http://localhost:1', { step: 1, rejected: true })).status, 404);
  assert.equal((await post(url, origin, { step: 0, rejected: true })).status, 409);
  assert.equal((await post(url, origin, { step: 1, rejected: true })).status, 204);
  await assert.rejects(answer, /Rejected/);
});

test('the page holds both addresses that localhost can mean, until it closes', onIpv6, async () => {
  const { page, url } = await openPage();
  assert.equal(new URL(url).hostname, 'localhost', 'the passkey belongs to localhost');
  for (const address of ['127.0.0.1', '::1']) assert.equal(await statusAt(address, url), 200, address);
  await page.close('Done');
  for (const address of ['127.0.0.1', '::1']) await assert.rejects(statusAt(address, url), /ECONNREFUSED/, address);
});

test('the page only answers to its own name', async () => {
  const { url } = await openPage();
  const { port } = new URL(url);
  // Another site can point its own domain at this computer.
  for (const host of [`rebound.example:${port}`, `127.0.0.1:${port}`, 'localhost']) {
    assert.equal(await statusAt('127.0.0.1', url, host), 404, host);
  }
});

test('a port that another program has on ::1 is not used', onIpv6, async (t) => {
  const other = createServer();
  let taken = 0;
  const listening = beforeIpv6(async (_server, port) => {
    if (taken) return true;
    taken = port;
    await new Promise<void>((resolve) => other.once('listening', resolve).listen({ port, host: '::1' }));
    return true;
  });
  t.after(() => listening.mock.restore());
  const { url } = await openPage();
  assert.ok(taken);
  assert.notEqual(Number(new URL(url).port), taken);
  assert.equal(await statusAt('::1', url), 200);
  await assert.rejects(statusAt('127.0.0.1', `http://localhost:${taken}/`), /ECONNREFUSED/, 'the first port is given back');
});

test('the page gives up when no port is free on ::1', async (t) => {
  const listening = beforeIpv6((server) => server.emit('error', Object.assign(new Error('taken'), { code: 'EADDRINUSE' })) && false);
  t.after(() => listening.mock.restore());
  await assert.rejects(openPage(), /taken/);
  assert.equal(listening.mock.callCount(), 20, 'ten ports, on two addresses');
});

for (const code of ['EADDRNOTAVAIL', 'EAFNOSUPPORT']) {
  test(`the page works without IPv6 (${code})`, async (t) => {
    const listening = beforeIpv6((server) => server.emit('error', Object.assign(new Error('no IPv6'), { code })) && false);
    t.after(() => listening.mock.restore());
    const { url } = await openPage();
    assert.equal(await statusAt('127.0.0.1', url), 200);
  });
}

test('an incomplete answer is refused', async () => {
  const { answer, url, origin } = await openPage();
  await post(url, origin, { step: 1, result: { authenticatorData: 5 } });
  await assert.rejects(answer, /incomplete/);
});

// CI sets CHROME_PATH, so this can only be skipped on a developer's machine.
const chrome = findChrome();
test('creates and uses a real passkey in Chrome', { skip: !chrome && 'Chrome not found', timeout: 60_000 }, async () => {
  const { page, answer: created, url } = await openCreation();
  const browser = await openTestBrowser(chrome!, url);
  const stop = browser.confirmEveryStep();
  try {
    const { publicKey, credentialId } = await created;
    assert.equal(publicKey.length, 65);
    assert.equal(publicKey[0], 4);

    const owner = new PasskeyOwner(page, publicKey, credentialId);
    // Enough signatures to meet both a high and a low `s`.
    for (let round = 0; round < 6; round += 1) {
      const hash = createHash('sha256').update(String(round)).digest();
      const assertion = await owner.approve(hash, REQUEST);
      assert.ok(isApprovedBy(publicKey, assertion));
      assert.equal(JSON.parse(Buffer.from(assertion.clientData).toString()).challenge, hash.toString('base64url'));
      assert.equal(assertion.authenticatorData[32]! & 0x05, 0x05, 'present and verified');
    }

    const stranger = new PasskeyOwner(page, Buffer.from(publicKey).with(64, publicKey[64]! ^ 1), credentialId);
    await assert.rejects(stranger.approve(HASH, REQUEST));

    await page.close('Done');
    assert.equal(
      await browser.evaluate(`new Promise((resolve) => setTimeout(() => resolve(document.getElementById('title').textContent), 200))`),
      'Done',
    );
  } finally {
    stop();
    await browser.close();
  }
});

test('a request is shown as text, never as markup', { skip: !chrome && 'Chrome not found', timeout: 60_000 }, async () => {
  const { page, answer, url } = await openPage();
  const browser = await openTestBrowser(chrome!, url);
  try {
    const shown = `new Promise((resolve) => { const timer = setInterval(() => {
      const cell = document.querySelector('dd');
      if (cell) { clearInterval(timer); resolve(cell.textContent); }
    }, 50); })`;
    assert.equal(await browser.evaluate(shown), 'C<b>ABC</b>');
    for (const width of [360, 1280]) {
      assert.equal(await browser.evaluate(`document.body.style.width = '${width}px', document.querySelector('main').scrollWidth <= ${width}`), true);
    }
    await browser.evaluate('document.getElementById("reject").click()');
    await assert.rejects(answer, /Rejected/);
    await page.close('Stopped');
  } finally {
    await browser.close();
  }
});

/** Text of the page once its title is `title`. */
const pageAt = (title: string) => `new Promise((resolve) => { const timer = setInterval(() => {
  if (document.getElementById('title').textContent !== ${JSON.stringify(title)}) return;
  clearInterval(timer);
  resolve(document.querySelector('section').innerText);
}, 50); })`;

test('the page never offers to retry when only the terminal is gone', { skip: !chrome && 'Chrome not found', timeout: 60_000 }, async () => {
  const { url } = await openCreation();
  const browser = await openTestBrowser(chrome!, url);
  try {
    await browser.evaluate(pageAt('Create the owner passkey'));
    // The passkey works, but its answer is not accepted.
    await browser.evaluate(`(() => {
      const real = window.fetch;
      window.fetch = (url, init) => url === 'answer' ? Promise.resolve(new Response('', { status: 409 })) : real(url, init);
      document.getElementById('confirm').click();
    })()`);
    const shown = String(await browser.evaluate(pageAt('The command has stopped waiting')));
    assert.match(shown, /run the command again/);
    assert.doesNotMatch(shown, /passkey was not used|Create passkey/);
  } finally {
    await browser.close();
  }
});

test('an open decision follows the command when it moves on', { skip: !chrome && 'Chrome not found', timeout: 60_000 }, async () => {
  const { page, answer, url, origin } = await openPage();
  const browser = await openTestBrowser(chrome!, url);
  try {
    await browser.evaluate(pageAt(REQUEST.title));
    // Another tab answers first.
    await post(url, origin, { step: 1, rejected: true });
    await assert.rejects(answer, /Rejected/);
    await browser.evaluate(pageAt('Working in the terminal…'));
    await page.close('Stopped');
    await browser.evaluate(pageAt('Stopped'));
  } finally {
    await browser.close();
  }
});
