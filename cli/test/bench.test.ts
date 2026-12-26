import assert from 'node:assert/strict';
import { get } from 'node:https';
import { test } from 'node:test';
import { rpc } from '@stellar/stellar-sdk';
import { PasskeyPage } from '../src/passkey.ts';
import { startBench, stopBench } from './bench.ts';

test('a test that reaches a real network or opens a browser fails', async () => {
  const bench = startBench();
  await assert.rejects(fetch('https://issuer.invalid'));
  await assert.rejects(new rpc.Server('https://rpc.invalid').fundAddress('G'));
  await assert.rejects(new Promise((_, reject) => get('https://rpc.invalid').on('error', reject)));
  const page = new PasskeyPage();
  await assert.rejects(page.approve(new Uint8Array(32), { title: 'Pause', details: [] }));
  await page.close('Stopped');
  assert.throws(() => stopBench(bench), /tried to reach the outside/);
  assert.deepEqual(
    bench.escapes.map((what) => what.split(' ')[0]),
    ['fetch', 'friendbot', 'connection', 'program'],
  );
});
