/** The report of the token spike, compared with what the contract requires. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CliError } from '../../cli/src/failure.ts';
import { mismatches, publishable, type SpikeReport } from '../deploy/report.ts';
import { GOOD } from './fake-site.ts';

test('each requirement of the contract is checked', () => {
  assert.deepEqual(mismatches(GOOD), []);
  const wrong: Partial<SpikeReport['platformToA']>[] = [
    { audienceIsArray: true }, { lengthBytes: 4097 }, { issuerMatches: false }, { issuerKind: 'global' }, { algorithm: 'ES256' },
    { keyBits: 4096 }, { headerNames: ['alg'] }, { headerNames: ['alg', 'kid', 'crit'] }, { environment: 'preview' },
    { timesAreIntegers: false }, { lifetimeSeconds: 86_401 }, { lifetimeSeconds: null }, { notBeforeOffsetSeconds: 61 },
    { notBeforeOffsetSeconds: null }, { depth: 9 }, { hasEscapes: true }, { claimNames: ['aud'] },
  ];
  for (const change of wrong) {
    assert.equal(mismatches({ ...GOOD, platformToA: { ...GOOD.platformToA, ...change } }).length, 1, JSON.stringify(change));
  }
});

test('a report that holds a token or the team is not written', () => {
  for (const value of ['eyJhbGciOi', 'x'.repeat(65), 'my-team', 'https://oidc.vercel.com/my-team']) {
    assert.throws(() => publishable({ ...GOOD, platformToA: { algorithm: value } }, 'my-team'), CliError);
  }
});
