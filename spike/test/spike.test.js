import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { GET } from '../api/token-spike.js';
import { describeToken, parseJwt } from '../lib/jwt.js';
import { assertNoToken, reexchangeVerdict, runSpike } from '../lib/spike.js';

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

/** Fake Vercel. `onReexchange` answers when the source token is already exchanged. */
function fakeVercel(onReexchange, seen = []) {
  return async (url, init) => {
    if (url.endsWith('/.well-known/jwks')) {
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
    }
    const { token, aud } = JSON.parse(init.body);
    const exchanged = !parseJwt(token).claims.aud.startsWith('https://');
    const response = exchanged
      ? onReexchange(aud, token)
      : Response.json({ token: makeToken({ aud, act: { aud: parseJwt(token).claims.aud } }) });
    const body = await response.clone().json().catch(() => null);
    seen.push(token, ...(body?.token ? [body.token] : []));
    return response;
  };
}

const accept = (aud, token) =>
  Response.json({ token: makeToken({ aud, act: { aud: parseJwt(token).claims.aud } }) });
const refuse = (status) => (_aud, token) => Response.json({ error: token }, { status });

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

for (const [name, onReexchange, verdict] of [
  ['accepted', accept, 'yes'],
  ['refused', refuse(403), 'no'],
  ['rate limited', refuse(429), 'inconclusive'],
  ['a server error', refuse(500), 'inconclusive'],
  ['answered with the old audience', (_aud, token) => Response.json({ token }), 'inconclusive'],
]) {
  test(`a re-exchange that is ${name} gives "${verdict}" and leaks nothing`, async () => {
    const seen = [];
    const report = await runSpike(makeToken(), fakeVercel(onReexchange, seen));
    assert.equal(report.customAudience, 'yes');
    assert.equal(report.reexchange, verdict);
    assert.equal(report.platformToA.keyBits, 2048);
    assert.ok(seen.length >= 5);
    assertNoToken(report, seen);
    assert.doesNotMatch(JSON.stringify(report), /private/);
  });
}

test('the actor audience tells a direct exchange from a second one', async () => {
  const report = await runSpike(makeToken(), fakeVercel(accept));
  assert.equal(report.platformToA.actorAudience, 'platform');
  assert.equal(report.aToB.actorAudience, 'source');
});

test('a refused control exchange makes the verdict inconclusive', () => {
  const ok = { tokenReturned: true, audienceMatches: true, signatureValid: true, status: 200 };
  const refused = { tokenReturned: false, status: 400 };
  assert.equal(reexchangeVerdict(ok, refused, refused), 'inconclusive');
  assert.equal(reexchangeVerdict(ok, { ...ok, signatureValid: false }, ok), 'inconclusive');
});

test('a network failure is inconclusive', async () => {
  const report = await runSpike(makeToken(), async () => {
    throw new Error('offline');
  });
  assert.equal(report.customAudience, 'inconclusive');
  assert.equal(report.reexchange, 'inconclusive');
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
  mock.method(globalThis, 'fetch', fakeVercel(refuse(403)));

  const good = await call({ authorization, 'x-vercel-oidc-token': token });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get('cache-control'), 'no-store');
  assertNoToken(await good.json(), [token]);

  const bad = await call({ authorization, 'x-vercel-oidc-token': `${token}!` });
  assert.equal(bad.status, 500);
  assert.deepEqual(await bad.json(), { error: 'spike failed' });
  assert.ok(logs.every((log) => log.mock.callCount() === 0));
});
