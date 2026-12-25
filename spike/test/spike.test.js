import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { GET } from '../api/token-spike.js';
import { describeToken, parseJwt } from '../lib/jwt.js';
import { assertNoToken, pathOutcome, reexchangeVerdict, runSpike } from '../lib/spike.js';

// Local test issuer: nothing here was signed by Vercel.
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ACCESS_KEY = 'k'.repeat(32);
const NOW = 1_800_000_000;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function makeToken(claims = {}) {
  const body = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'test' })}.${encode({
    iss: 'https://oidc.vercel.com/private-team',
    aud: 'https://vercel.com/private-team',
    project_id: 'prj_private',
    environment: 'production',
    iat: NOW,
    nbf: NOW,
    exp: NOW + 7200,
    ...claims,
  })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

const PLATFORM_AUDIENCE = 'https://vercel.com/private-team';

const accept = (aud, token) =>
  Response.json({
    token: makeToken({
      aud: aud ?? PLATFORM_AUDIENCE,
      act: { aud: parseJwt(token).claims.aud },
    }),
  });
// Quotes the token, as a careless server could.
const refuse = (status) => (_aud, token) => Response.json({ error: token }, { status });

/**
 * Fake Vercel: accepts the platform token for any audience and lets
 * `onExchanged` answer for a token that was already exchanged.
 */
function fakeVercel(onExchanged, seen = []) {
  return async (url, init) => {
    if (url.endsWith('/.well-known/jwks')) {
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
    }
    const { token, aud } = JSON.parse(init.body);
    const answer = parseJwt(token).claims.act ? onExchanged : accept;
    const response = await answer(aud, token);
    const body = await response.clone().json().catch(() => null);
    seen.push(token, ...(body?.token ? [body.token] : []));
    return response;
  };
}

/** Runs the spike without real waiting and records the waits. */
async function run(onExchanged, { seen = [], waits = [] } = {}) {
  const report = await runSpike(makeToken(), fakeVercel(onExchanged, seen), async (ms) => {
    waits.push(ms);
  });
  assertNoToken(report, seen);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  return report;
}

const isCustom = (aud) => /^[0-9a-f]{64}$/.test(aud ?? '');
const outcomes = (report) =>
  Object.fromEntries(Object.entries(report.reexchangePaths).map(([k, v]) => [k, v.outcome]));

test('describeToken returns lengths, names and durations, not identifying values', () => {
  const token = makeToken();
  const facts = describeToken(token);
  assert.equal(facts.lengthBytes, token.length);
  assert.equal(facts.lifetimeSeconds, 7200);
  assert.equal(facts.issuerKind, 'team');
  assert.equal(facts.environment, 'production');
  assert.ok(facts.claimNames.includes('project_id'));
  assert.doesNotMatch(JSON.stringify(facts), /private/);
});

test('describeToken hides values outside the fixed lists', () => {
  const facts = describeToken(
    makeToken({ iss: 'https://evil.example', environment: 'private-env', exp: 'private' }),
  );
  assert.equal(facts.issuerKind, 'other');
  assert.equal(facts.environment, 'other');
  assert.equal(facts.lifetimeSeconds, null);
  assert.doesNotMatch(JSON.stringify(facts), /private|evil/);
});

test('parseJwt rejects malformed tokens without quoting them', () => {
  const secret = Buffer.from('not json').toString('base64url');
  for (const token of [undefined, '', 'a.b', 'a.b.c.d', 'a.b=.c', `${secret}.${secret}.x`]) {
    assert.throws(() => parseJwt(token), { message: 'malformed token' });
  }
});

test('assertNoToken catches a fragment from any part of a token', () => {
  const token = makeToken();
  for (const start of [0, 100, token.length - 16]) {
    assert.throws(() => assertNoToken({ a: token.slice(start, start + 16) }, [token]));
  }
  assert.deepEqual(assertNoToken({ a: 'fine' }, [token]), { a: 'fine' });
});

for (const [name, onExchanged, verdict] of [
  ['accepted', accept, 'yes'],
  ['refused', refuse(403), 'no'],
  ['rate limited', refuse(429), 'inconclusive'],
  ['a server error', refuse(500), 'inconclusive'],
  ['answered with the old token', (_aud, token) => Response.json({ token }), 'inconclusive'],
  ['answered without a token', () => Response.json({}), 'inconclusive'],
  ['answered with a malformed token', () => Response.json({ token: 'x.y' }), 'inconclusive'],
]) {
  test(`a re-exchange that is ${name} gives "${verdict}" and leaks nothing`, async () => {
    const seen = [];
    const report = await run(onExchanged, { seen });
    assert.equal(report.customAudience, 'yes');
    assert.equal(report.reexchange, verdict);
    assert.equal(report.platformToA.keyBits, 2048);
    assert.deepEqual(Object.keys(report.reexchangePaths), [
      'direct',
      'withoutAudience',
      'defaultAudience',
    ]);
    assert.ok(seen.length >= 7);
  });
}

for (const [path, opens] of [
  ['withoutAudience', (aud) => aud === undefined],
  ['defaultAudience', (aud) => aud === PLATFORM_AUDIENCE],
]) {
  test(`a detour open only through ${path} gives "yes"`, async () => {
    const report = await run((aud, token) => {
      const fromCustom = isCustom(parseJwt(token).claims.aud);
      return !fromCustom || opens(aud) ? accept(aud, token) : refuse(403)(aud, token);
    });
    assert.equal(report.reexchange, 'yes');
    assert.deepEqual(outcomes(report), {
      direct: 'refused',
      withoutAudience: 'refused',
      defaultAudience: 'refused',
      [path]: 'accepted',
    });
  });
}

test('a detour that returns a token which is then refused for B gives "no"', async () => {
  const report = await run((aud, token) =>
    isCustom(aud) ? refuse(403)(aud, token) : accept(aud, token),
  );
  assert.equal(report.reexchange, 'no');
  assert.equal(report.reexchangePaths.defaultAudience.steps.length, 2);
});

test('one unclear path is enough to rule out "no"', async () => {
  const report = await run((aud, token) => refuse(aud === undefined ? 503 : 403)(aud, token));
  assert.equal(outcomes(report).withoutAudience, 'inconclusive');
  assert.equal(report.reexchange, 'inconclusive');
});

test('a network failure during the re-exchange is inconclusive', async () => {
  const report = await run(() => {
    throw new Error('offline');
  });
  assert.equal(report.reexchange, 'inconclusive');
});

test('a token refused only while fresh is accepted on the retry', async () => {
  const waits = [];
  const report = await run(
    (aud, token) => (waits.length === 0 ? refuse(401)(aud, token) : accept(aud, token)),
    { waits },
  );
  assert.equal(report.reexchange, 'yes');
  assert.equal(report.reexchangePaths.direct.outcome, 'accepted');
  assert.deepEqual(waits, [5000]);
});

test('each refusal is retried exactly once', async () => {
  const waits = [];
  let calls = 0;
  await run((aud, token) => {
    calls += 1;
    return refuse(403)(aud, token);
  }, { waits });
  assert.equal(waits.length, 3);
  assert.equal(calls, 6);
});

test('the actor audience tells a direct exchange from a second one', async () => {
  const report = await run(accept);
  assert.equal(report.platformToA.actorAudience, 'platform');
  assert.equal(report.reexchangePaths.direct.steps[0].actorAudience, 'source');
  assert.equal(report.reexchangePaths.defaultAudience.steps[1].actorAudience, 'platform');
});

test('verdicts need a complete path and a working control', () => {
  const ok = { tokenReturned: true, audienceMatches: true, signatureValid: true, status: 200 };
  const refused = { tokenReturned: false, status: 400 };
  assert.equal(pathOutcome([ok], 2), 'inconclusive');
  assert.equal(reexchangeVerdict(ok, refused, ['refused']), 'inconclusive');
  assert.equal(reexchangeVerdict(ok, { ...ok, signatureValid: false }, ['accepted']), 'inconclusive');
  assert.equal(reexchangeVerdict(ok, ok, []), 'inconclusive');
});

test('a failure of the first exchange is inconclusive', async () => {
  const report = await runSpike(makeToken(), async () => {
    throw new Error('offline');
  });
  assert.equal(report.customAudience, 'inconclusive');
  assert.equal(report.reexchange, 'inconclusive');
  assert.deepEqual(report.reexchangePaths, {});
});

beforeEach(() => {
  process.env.SPIKE_ACCESS_KEY = ACCESS_KEY;
});
afterEach(() => mock.restoreAll());

const call = (headers) => GET(new Request('https://spike.example/api/token-spike', { headers }));

test('the route is closed without a key and refuses a wrong one', async () => {
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ authorization: 'Bearer wrong' })).status, 401);
  delete process.env.SPIKE_ACCESS_KEY;
  assert.equal((await call({ authorization: 'Bearer ' })).status, 503);
});

test('the route reports a missing platform token', async () => {
  assert.equal((await call({ authorization: `Bearer ${ACCESS_KEY}` })).status, 503);
});

test('the route returns the report, logs nothing, and hides a failure cause', async () => {
  const logs = ['log', 'info', 'warn', 'error'].map((level) => mock.method(console, level));
  const token = makeToken();
  const authorization = `Bearer ${ACCESS_KEY}`;
  mock.method(globalThis, 'fetch', fakeVercel(accept));

  const good = await call({ authorization, 'x-vercel-oidc-token': token });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get('cache-control'), 'no-store');
  assertNoToken(await good.json(), [token]);

  const bad = await call({ authorization, 'x-vercel-oidc-token': `${token}!` });
  assert.equal(bad.status, 500);
  assert.deepEqual(await bad.json(), { error: 'spike failed' });
  assert.ok(logs.every((log) => log.mock.callCount() === 0));
});
