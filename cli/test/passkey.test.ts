import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import { request } from 'node:http';
import { mock, test } from 'node:test';
import { isApprovedBy } from '../src/owner.ts';
import { PasskeyOwner, PasskeyPage } from '../src/passkey.ts';
import { findChrome, openTestBrowser } from './browser.ts';

const REQUEST = { title: 'Pause server payments', details: [['Account', 'C<b>ABC</b>']] as [string, string][] };
const HASH = createHash('sha256').update('call').digest();

/** Opens a page without a browser and starts one request on it. */
async function openPage() {
  const opened = Promise.withResolvers<string>();
  const page = new PasskeyPage(opened.resolve);
  const answer = page.approve(HASH, REQUEST);
  answer.catch(() => {});
  const url = await opened.promise;
  return { page, answer, url, origin: new URL(url).origin };
}

const post = (url: string, origin: string, body: object) =>
  fetch(`${url}answer`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });

test('the page only answers itself', async () => {
  const { page, answer, url, origin } = await openPage();
  assert.equal((await fetch(origin)).status, 404);
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await post(url, 'http://localhost:1', { step: 1, rejected: true })).status, 404);
  assert.equal((await post(url, origin, { step: 0, rejected: true })).status, 409);
  assert.equal((await post(url, origin, { step: 1, rejected: true })).status, 204);
  await assert.rejects(answer, /Rejected/);
  await page.close('Done');
});

test('the page is on 127.0.0.1, even where localhost means ::1', async () => {
  // As in a container without IPv6, where a client only tries 127.0.0.1.
  const lookup = mock.method(dns, 'lookup', (name: string, _all: object, done: (error: null, found: object[]) => void) =>
    done(null, [name === 'localhost' ? { address: '::1', family: 6 } : { address: name, family: 4 }]),
  );
  const { page, answer, url } = await openPage().finally(() => lookup.mock.restore());
  const { host, port, pathname } = new URL(url);
  assert.equal(host, `localhost:${port}`, 'the passkey belongs to localhost');
  const status = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: pathname, headers: { host } }, (response) => resolve(response.resume().statusCode))
      .on('error', reject)
      .end();
  });
  assert.equal(status, 200);
  await page.close('Done');
  await assert.rejects(answer, /closed/);
});

test('an incomplete answer is refused', async () => {
  const { page, answer, url, origin } = await openPage();
  await post(url, origin, { step: 1, result: { authenticatorData: 5 } });
  await assert.rejects(answer, /incomplete/);
  await page.close('Done');
});

// CI sets CHROME_PATH, so this can only be skipped on a developer's machine.
const chrome = findChrome();
test('creates and uses a real passkey in Chrome', { skip: !chrome && 'Chrome not found', timeout: 60_000 }, async () => {
  const opened = Promise.withResolvers<string>();
  const page = new PasskeyPage(opened.resolve);
  const created = page.create('Emptyenv prj_test');
  const browser = await openTestBrowser(chrome!, await opened.promise);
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
  const opened = Promise.withResolvers<string>();
  const page = new PasskeyPage(opened.resolve);
  const created = page.create('Emptyenv prj_test');
  const browser = await openTestBrowser(chrome!, await opened.promise);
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
    created.catch(() => {});
    await browser.close();
    await page.close('Stopped');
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
