import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { EmptyenvError } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import { FakeTestnet } from '../../cli/test/shared/fake-testnet.ts';
import { POST as attack } from '../app/api/attack/[name]/route.ts';
import { GET as environment } from '../app/api/environment/route.ts';
import { POST as start } from '../app/api/payment/route.ts';
import { POST as send } from '../app/api/payment/send/route.ts';
import { GET as status } from '../app/api/status/route.ts';
import { place, TEST_PROJECT } from '../lib/server/identity.ts';
import { count, resetLimits } from '../lib/server/limits.ts';
import { toProblem } from '../lib/server/problem.ts';
import { forgetStatus } from '../lib/server/status.ts';
import { respond } from '../lib/server/respond.ts';
import type { AttackResult, EnvironmentList, Problem, Recorded, Status } from '../lib/types.ts';
import { setUp } from '../local/setup.ts';

const before = { ...process.env };
let testnet: FakeTestnet;
let logged: string[];

beforeEach(async () => {
  logged = [];
  for (const stream of ['log', 'warn', 'error'] as const) {
    mock.method(console, stream, (...line: unknown[]) => logged.push(line.join(' ')));
  }
  // Every pause ends at once, except deadlines.
  const wait = globalThis.setTimeout;
  mock.method(globalThis, 'setTimeout', ((callback: () => void, ms = 0) => wait(callback, ms >= 20_000 ? ms : 0)) as typeof setTimeout);
  testnet = new FakeTestnet();
  testnet.install();
  Object.assign(process.env, await setUp(() => {}));
  resetLimits();
  forgetStatus();
});

afterEach(() => {
  mock.restoreAll();
  for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
});

type Answer<T> = T & { problem?: Problem };
const post = (body?: string, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api', { method: 'POST', headers, ...(body !== undefined && { body }) });
const json = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as Answer<T>;
const run = (name: string) => json<AttackResult>(attack(post(), { params: Promise.resolve({ name }) }));
const authorize = async () => (await json<{ payment: string }>(start(post()))).payment;
const pay = async () => json<AttackResult>(send(post(await authorize())));
const now = () => {
  forgetStatus();
  return json<Status>(status());
};
const results = ({ checks }: AttackResult) => checks.map(({ actual }) => actual);
const allAsExpected = ({ checks }: AttackResult) => checks.every(({ expected, actual }) => expected === actual);

test('a visitor gets one payment, with its transaction', async () => {
  const { checks } = await pay();
  assert.equal(checks[0]!.actual, 'accepted');
  assert.match((checks[0]!.evidence as { transaction: string }).transaction, /^[0-9a-f]{64}$/);
  const { recipientBalance, paidToday, token } = await now();
  assert.deepEqual([recipientBalance, paidToday, token], ['1', '1', 'test XLM']);
});

test('the same payment sent many times, at once and later, pays once', async () => {
  const payment = await authorize();
  const answers = await Promise.all([1, 2, 3].map(() => json<AttackResult>(send(post(payment)))));
  answers.push(await json<AttackResult>(send(post(payment))));
  const hashes = new Set(answers.map(({ checks }) => JSON.stringify(checks[0]!.evidence)));
  assert.equal(hashes.size, 1, 'every answer names the one transaction');
  assert.match(answers.at(-1)!.note!, /not made twice/);
  assert.equal((await now()).paidToday, '1');
});

test('a payment whose answer is lost is found again, not repeated', async () => {
  const payment = await authorize();
  testnet.losesAnswers = true;
  await send(post(payment));
  testnet.losesAnswers = false;
  assert.equal((await json<AttackResult>(send(post(payment)))).checks[0]!.actual, 'accepted');
  assert.equal((await now()).paidToday, '1');
});

test('the thief is refused each time, for the announced reason', async () => {
  const result = await run('steal');
  assert.deepEqual(results(result), [
    'refused, 10 MalformedToken',
    'refused, Error(Auth, InvalidAction)',
    'refused, Error(Auth, InvalidAction)',
    'refused, 6 UnknownRecipient',
    'refused, 7 OverCap',
  ]);
  assert.ok(allAsExpected(result));
  assert.equal((await now()).paidToday, '0');
});

test('a replay needs a payment, then is refused', async () => {
  assert.equal((await run('replay')).problem!.code, 'nothing-to-replay');
  const paid = await pay();
  const result = await run('replay');
  assert.deepEqual(results(result), ['refused, 8 Replayed', 'refused, 16 WrongAudience']);
  assert.ok(allAsExpected(result));
  assert.equal(result.attacked!.transaction, (paid.checks[0]!.evidence as { transaction: string }).transaction);
});

test('a replay of a token that is over is refused for its date', async () => {
  await pay();
  const today = Date.now();
  mock.method(Date, 'now', () => today + 24 * 3_600_000);
  forgetStatus();
  const result = await run('replay');
  assert.deepEqual(results(result), ['refused, 19 Expired', 'refused, 16 WrongAudience']);
  assert.ok(allAsExpected(result));
});

test('a replay copies a payment of the site, not a later one of another amount', async () => {
  const paid = await pay();
  testnet.account.forgets.add(18);
  assert.equal(results(await run('preview'))[0], 'accepted', 'a small payment was made');
  assert.equal((await run('replay')).attacked!.transaction, (paid.checks[0]!.evidence as { transaction: string }).transaction);
});

test('preview is refused, and production accepted for the same payment', async () => {
  const result = await run('preview');
  assert.deepEqual(results(result), ['refused, 18 WrongEnvironment', 'accepted']);
  assert.ok(allAsExpected(result));
  assert.notEqual(result.checks[0]!.evidence, 'simulation');
});

test('an account that accepts preview tokens is reported as not expected', async () => {
  testnet.account.forgets.add(18);
  assert.equal(allAsExpected(await run('preview')), false);
});

test('held payments cannot take the room that the attacks need', async () => {
  await fillTheCap();
  const { blocked, attacksBlocked, paidToday } = await now();
  assert.deepEqual([blocked!.code, attacksBlocked, paidToday], ['cap', undefined, '10']);
  assert.equal((await json(start(post()))).problem!.code, 'cap');
  for (const name of ['steal', 'preview']) assert.ok(allAsExpected(await run(name)), name);
  const replayed = await run('replay');
  assert.deepEqual(results(replayed), ['refused, 7 OverCap', 'refused, 16 WrongAudience']);
  assert.ok(allAsExpected(replayed));
  assert.match(replayed.note!, /cap/);
});

test('a held payment that no longer fits under the cap says so', async () => {
  const late = await authorize();
  await fillTheCap();
  const { problem } = await json(send(post(late)));
  assert.equal(problem!.code, 'cap');
  assert.match(problem!.message, /midnight UTC/);
});

test('an over-cap refusal with room left is not what a replay expects', async () => {
  await pay();
  testnet.account.forgets.add(8);
  assert.equal(allAsExpected(await run('replay')), false);
});

test('a cap used to the last unit stops the attacks at once, with the reason', async () => {
  await pay();
  testnet.account.cap = 10_000_000n;
  assert.equal((await now()).attacksBlocked!.code, 'cap');
  for (const name of ['steal', 'replay', 'preview']) {
    const { problem } = await run(name);
    assert.equal(problem!.code, 'cap', name);
    assert.match(problem!.message, /recorded results/);
  }
});

test('a cap that fills up during an attack is named, not blamed on testnet', async () => {
  await now();
  // The state just read is still remembered.
  testnet.account.cap = 0n;
  assert.equal((await run('steal')).problem!.code, 'cap');
});

test('a payment made earlier today can be replayed, even half a day later', async () => {
  await pay();
  testnet.ledger += 12_000;
  assert.ok(allAsExpected(await run('replay')));
});

test('an empty fee key stops everything, with a reason', async () => {
  testnet.xlm = 20_000_000n;
  assert.equal((await now()).blocked!.code, 'fees');
  assert.equal((await json(start(post()))).problem!.code, 'fees');
  assert.equal((await run('steal')).problem!.code, 'fees');
});

test('a held payment names the empty fee key, and can be followed afterwards', async () => {
  const [held, made] = [await authorize(), await authorize()];
  await send(post(made));
  testnet.xlm = 15_000_000n;
  const { sent } = testnet;
  assert.equal((await json(send(post(held)))).problem!.code, 'fees');
  assert.equal(testnet.sent, sent, 'nothing is tried');
  assert.equal((await json<AttackResult>(send(post(made)))).checks[0]!.actual, 'accepted');
  testnet.xlm = 100_000_000_000n;
  assert.equal((await json<AttackResult>(send(post(held)))).checks[0]!.actual, 'accepted');
});

test('a held payment names the empty account, and can be followed afterwards', async () => {
  const [held, made] = [await authorize(), await authorize()];
  await send(post(made));
  testnet.accountBalance = 9_999_999n;
  const { sent } = testnet;
  assert.equal((await json(send(post(held)))).problem!.code, 'funds');
  assert.equal((await json<AttackResult>(send(post(made)))).checks[0]!.actual, 'accepted');
  assert.equal(testnet.sent, sent, 'nothing is tried');
});

test('an account with too little money says so: first for a payment, then for the attacks', async () => {
  testnet.accountBalance = 9_999_999n;
  const low = await now();
  assert.deepEqual([low.blocked?.code, low.attacksBlocked], ['funds', undefined]);
  testnet.accountBalance = 999_999n;
  assert.equal((await now()).attacksBlocked?.code, 'funds');
  assert.equal((await run('steal')).problem!.code, 'funds');
});

test('a paused account stops everything, with the reason', async () => {
  testnet.account.accept('set_paused', [true], []);
  const { blocked, attacksBlocked } = await now();
  assert.deepEqual([blocked?.code, attacksBlocked?.code], ['paused', 'paused']);
  assert.equal((await json(start(post()))).problem!.code, 'paused');
});

test('a held payment that is too old is expired, and one that the ledger forgot is of unknown result', async () => {
  const payment = await authorize();
  testnet.ledger += 1_000;
  assert.equal((await json(send(post(payment)))).problem!.code, 'expired');
  const forgotten = new EmptyenvError('uncertain', 'too late to know', { retry: 'check' });
  assert.equal(toProblem(forgotten).code, 'unclear');
});

test('a silent testnet gives a clear answer that leaks nothing', async () => {
  process.env.STELLAR_RPC_URL = 'https://rpc.example.invalid/private-access-key';
  const payment = await authorize();
  testnet.beforeAnswer = () => {
    throw new Error(`connect failed: ${process.env.STELLAR_RPC_URL} ${process.env.FEE_PAYER_SECRET_KEY}`);
  };
  forgetStatus();
  for (const response of [await status(), await start(post()), await send(post(payment)), await attack(post(), { params: Promise.resolve({ name: 'steal' }) })]) {
    assert.equal(response.status, 503);
    const { problem } = (await response.json()) as { problem: Problem };
    assert.equal(problem.code, 'slow');
  }
  assertNoSecret(logged.join('\n'));
  assert.doesNotMatch(logged.join('\n'), /private-access-key/);
});

test('work that takes too long is answered before the host stops the function', async () => {
  const { problem } = await json(respond(() => new Promise(() => {}), 1));
  assert.equal(problem!.code, 'slow');
});

test('no answer and no log holds a secret or a token', async () => {
  const payment = await authorize();
  const texts = [payment, Buffer.from(payment, 'base64url').toString('latin1')];
  for (const response of [await status(), await environment(), await send(post(payment))]) texts.push(await response.text());
  for (const name of ['steal', 'replay', 'preview']) texts.push(JSON.stringify(await run(name)));
  assertNoSecret([...texts, ...logged].join('\n'));
});

test('every variable is listed, with values only for public ones', async () => {
  process.env.SOMETHING_UNEXPECTED = 'its-value';
  process.env.STELLAR_RPC_URL = 'https://rpc.example.invalid/private-access-key';
  const list = await json<EnvironmentList>(environment());
  const names = [...list.own.map(({ name }) => name), ...list.others];
  for (const name of Object.keys(process.env)) assert.ok(names.includes(name), name);
  assert.doesNotMatch(JSON.stringify(list), /its-value|private-access-key/);
  assert.deepEqual(list.own.filter(({ secret }) => secret).map(({ name }) => name), [
    'FEE_PAYER_SECRET_KEY',
    'STELLAR_RPC_URL',
    'EMPTYENV_TEST_ISSUER_KEY',
  ]);
  // A key pasted in a public variable.
  process.env.DEMO_RECIPIENT = Keypair.random().secret();
  assert.ok(!JSON.stringify(await json(environment())).includes(process.env.DEMO_RECIPIENT));
});

test('a changed or invented payment is refused', async () => {
  const payment = await authorize();
  const changed = `${payment.slice(0, 40)}${payment[40] === 'A' ? 'B' : 'A'}${payment.slice(41)}`;
  const { sent } = testnet;
  for (const body of [changed, 'AAAA', '', '{"amount":100}', 'A'.repeat(30_000)]) {
    assert.equal((await json(send(post(body)))).problem!.code, 'unclear', body.slice(0, 20));
  }
  assert.equal(testnet.sent, sent);
});

test('other sites and unknown attacks get nothing', async () => {
  const payment = await authorize();
  const elsewhere = { 'sec-fetch-site': 'cross-site' };
  const { sent } = testnet;
  for (const answer of [
    start(post(undefined, elsewhere)),
    send(post(payment, elsewhere)),
    attack(post(undefined, elsewhere), { params: Promise.resolve({ name: 'steal' }) }),
  ]) {
    assert.equal((await json(answer)).problem!.code, 'wrong-place');
  }
  assert.equal(testnet.sent, sent);
  assert.equal((await attack(post(), { params: Promise.resolve({ name: 'constructor' }) })).status, 404);
});

test('one visitor cannot use up the site', async () => {
  const visitor = { 'x-real-ip': '192.0.2.1' };
  for (let use = 0; use < 3; use += 1) assert.equal((await start(post(undefined, visitor))).status, 200);
  const refused = await start(post(undefined, visitor));
  assert.equal(refused.status, 429);
  assert.match((await json<object>(refused)).problem!.message, /Try again in \d+ minutes?\./);
  assert.equal((await start(post(undefined, { 'x-real-ip': '192.0.2.2' }))).status, 200);
});

test('limits end after ten minutes, and count everyone too', () => {
  for (let use = 0; use < 20; use += 1) count('pay', `visitor ${use}`, 0);
  assert.throws(() => count('pay', 'another', 1_000), /10 minutes/);
  assert.doesNotThrow(() => count('pay', 'another', 10 * 60_000));
});

test('one visitor gets five payments a day', () => {
  const minute = 60_000;
  for (let use = 0; use < 5; use += 1) count('pay', '192.0.2.1', use * 20 * minute);
  assert.throws(() => count('pay', '192.0.2.1', 200 * minute), /5 payments.*21 hours/);
  assert.doesNotThrow(() => count('pay', '192.0.2.2', 200 * minute));
  assert.doesNotThrow(() => count('pay', '192.0.2.1', 24 * 60 * minute));
});

test('the many IPv6 addresses of one home are one visitor', () => {
  for (const address of ['2001:db8:1:2::1', '2001:db8:1:2:a:b:c:d', '2001:0db8:1:2::3']) count('pay', address, 0);
  assert.throws(() => count('pay', '2001:db8:1:2::4', 0), /Try again/);
  assert.doesNotThrow(() => count('pay', '2001:db8:1:3::1', 0));
});

test('the test issuer is used only when asked for in full, and never on Vercel', async () => {
  const places = (env: Record<string, string>) => {
    for (const name of ['DEMO_TOKENS', 'VERCEL', 'VERCEL_ENV']) delete process.env[name];
    Object.assign(process.env, env);
    return place();
  };
  assert.equal(places({}), 'outside-vercel');
  // The key alone, still set here, changes nothing.
  assert.equal(places({ VERCEL: '1', VERCEL_ENV: 'production' }), 'production');
  assert.equal(places({ VERCEL: '1', VERCEL_ENV: 'preview' }), 'preview');
  assert.equal(places({ DEMO_TOKENS: 'test-issuer' }), 'test');
  assert.throws(() => places({ DEMO_TOKENS: 'yes' }), /unknown value/);
  for (const environment of ['production', 'preview', 'development']) {
    assert.throws(() => places({ DEMO_TOKENS: 'test-issuer', VERCEL_ENV: environment }), /cannot be used on Vercel/);
  }
  assert.throws(() => places({ DEMO_TOKENS: 'test-issuer', VERCEL: '1' }), /cannot be used on Vercel/);
});

test("a production deployment pays with Vercel's token, and shows the recorded preview", async () => {
  const issuer = createTestIssuer({ projectId: TEST_PROJECT, key: process.env.EMPTYENV_TEST_ISSUER_KEY!, announce: () => {} });
  const asked = onVercel('production', (audience) => issuer.tokenSource().getToken(audience));
  testnet.account.statedIssuer = 'https://oidc.vercel.com/team';
  forgetStatus();
  logged = [];
  assert.ok(allAsExpected(await pay()));
  assert.equal(asked.length, 1);
  assert.equal((await run('preview')).problem!.code, 'wrong-place');
  assert.doesNotMatch(logged.join('\n'), /TEST ISSUER/);
});

test('a site whose account trusts another issuer says so', async () => {
  onVercel('production', () => 'unused');
  assert.equal((await now()).blocked!.code, 'setup');
});

test('a preview deployment asks Vercel for its token, sends the payment and is refused', async () => {
  await pay();
  const issuer = createTestIssuer({ projectId: TEST_PROJECT, key: process.env.EMPTYENV_TEST_ISSUER_KEY! });
  testnet.account.statedIssuer = 'https://oidc.vercel.com/team';
  forgetStatus();
  const asked = onVercel('preview', (audience) => issuer.tokenSource({ environment: 'preview' }).getToken(audience));
  const result = await run('preview');
  assert.deepEqual(results(result), ['refused, 18 WrongEnvironment']);
  assert.notEqual(result.checks[0]!.evidence, 'simulation');
  assert.equal(asked.length, 1);
  assert.equal((await run('steal')).problem!.code, 'wrong-place');
});

test('every recorded result is in docs/testnet.md too, with its date', () => {
  const recorded = JSON.parse(readFileSync(new URL('../recorded.json', import.meta.url), 'utf8')) as Recorded[];
  const evidence = readFileSync(new URL('../../docs/testnet.md', import.meta.url), 'utf8');
  assert.deepEqual([...new Set(recorded.map(({ step }) => step))].sort(), ['pay', 'preview', 'replay', 'steal']);
  for (const { transaction, at } of recorded) {
    const line = evidence.split('\n').find((text) => text.includes(transaction));
    assert.ok(line?.includes(at.slice(11, 19)), transaction);
  }
});

/** Holds payments until they fill the cap, then sends them all. */
async function fillTheCap(): Promise<void> {
  const held: string[] = [];
  for (let paid = 0; paid < 10; paid += 1) {
    resetLimits();
    held.push(await authorize());
  }
  for (const payment of held) await send(post(payment));
  resetLimits();
  forgetStatus();
}

/** Plays a Vercel deployment: its environment, and its token endpoint. */
function onVercel(environment: string, issue: (audience: string) => Promise<string> | string): string[] {
  const asked: string[] = [];
  delete process.env.DEMO_TOKENS;
  delete process.env.EMPTYENV_TEST_ISSUER_KEY;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: 'https://vercel.com/team', exp: Math.floor(Date.now() / 1000) + 3600 };
  Object.assign(process.env, {
    VERCEL: '1',
    VERCEL_ENV: environment,
    VERCEL_OIDC_TOKEN: `${part({ alg: 'RS256' })}.${part(claims)}.${part({})}`,
  });
  mock.method(globalThis, 'fetch', async (url: string, { body }: { body: string }) => {
    assert.match(String(url), /^https:\/\/oidc\.vercel\.com\//);
    const { aud } = JSON.parse(body) as { aud: string };
    asked.push(aud);
    return Response.json({ token: await issue(aud) });
  });
  return asked;
}

function assertNoSecret(text: string): void {
  for (const name of ['FEE_PAYER_SECRET_KEY', 'EMPTYENV_TEST_ISSUER_KEY']) assert.ok(!text.includes(process.env[name]!), name);
  assert.doesNotMatch(text, /eyJ/, 'a token, or its header or claims');
}
