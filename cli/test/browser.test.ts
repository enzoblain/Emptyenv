import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { chooseBrowser } from './browser.ts';

const folder = mkdtempSync(join(tmpdir(), 'emptyenv-browsers-'));
after(() => rmSync(folder, { recursive: true }));

const place = (path: string) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), '');
  return join(folder, path);
};
const cached = (build: string) =>
  `playwright/chromium_headless_shell-${build}/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const named = place('named');
const chrome = place('chrome');
const older = place(cached('999'));
const newest = place(cached('1200'));
const playwright = join(folder, 'playwright');
const absent = join(folder, 'absent');

test('the browser is chosen in the documented order, and named', () => {
  for (const [path, origin, variable, installed] of [
    [named, 'CHROME_PATH', named, [absent, chrome]],
    [chrome, 'installed Chrome', '', [absent, chrome]],
    [newest, "Chromium of Playwright's cache", '', [absent]],
  ] as const) {
    const said: string[] = [];
    const chosen = chooseBrowser((line) => said.push(line), variable, { installed: [...installed], playwright });
    assert.deepEqual(chosen, { path, skip: false });
    assert.deepEqual(said, [`Browser of the tests: ${origin}, ${path}`]);
  }
  rmSync(newest);
  assert.equal(chooseBrowser(() => {}, '', { installed: [], playwright }).path, older);
});

test('without a browser, the reason of the skipped tests says what was looked for', () => {
  const { path, skip } = chooseBrowser(assert.fail, '', { installed: [absent], playwright: absent });
  assert.equal(path, undefined);
  assert.match(String(skip), /CHROME_PATH is not set.*Chrome.*Playwright/);
});

test('a wrong CHROME_PATH is an error, not another browser', () => {
  assert.throws(() => chooseBrowser(assert.fail, absent, { installed: [chrome], playwright }), /CHROME_PATH names no file/);
});
