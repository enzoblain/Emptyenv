import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { EmptyenvError, pay } from '../src/index.ts';
import { failure, network, payment, startNetwork } from './fake-network.ts';

beforeEach(startNetwork);

test('an outage is not reported as a missing fee account', async () => {
  network.outages = Infinity;
  network.getAccount = async () => {
    throw new Error('Account not found: G...');
  };
  assert.match((await failure(pay(payment()))).message, /could not be reached/);
  network.outages = 0;
  network.feeAccount = undefined;
  assert.match((await failure(pay(payment()))).message, /fee key has no account/);
});

test('a server that never answers is given up on', async () => {
  mock.restoreAll();
  const limit = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, 'timeout', () => limit(50));
  mock.method(globalThis, 'fetch', (_: unknown, init?: RequestInit) => {
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  const { server: _, ...options } = payment();
  const outcome = await Promise.race([
    failure(pay(options)),
    new Promise((resolve) => setTimeout(resolve, 3_000, 'still waiting')),
  ]);
  assert.ok(outcome instanceof EmptyenvError, String(outcome));
  assert.match(outcome.message, /could not be reached/);
});
