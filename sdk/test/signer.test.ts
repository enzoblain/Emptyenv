import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { xdr } from '@stellar/stellar-sdk';
import { EmptyenvError, hostError, REFUSALS } from '../src/errors.ts';
import { tokenProver } from '../src/proof.ts';
import { vercelSigner } from '../src/signer.ts';
import { vercelTokenSource } from '../src/token-source.ts';
import { createTestIssuer, TEST_ISSUER } from '../src/testing.ts';

const ACCOUNT = 'CA7JTFXBKSO5KYMWRLBDYLNDKLGGJAHXYBVAUFNC5BJSIVBWCHZFY24K';
const HASH = new Uint8Array(32).fill(0xab);
const CALL = {
  networkId: HASH,
  signaturePayload: HASH,
  account: ACCOUNT,
  contract: ACCOUNT,
  functionName: 'transfer',
  args: [],
};

test('every contract error has a message, under the same code and name', () => {
  const source = readFileSync(new URL('../../soroban/src/error.rs', import.meta.url), 'utf8');
  const inContract = [...source.matchAll(/^ {4}(\w+) = (\d+),$/gm)].map(([, name, code]) => [code, name]);
  assert.ok(inContract.length > 20);
  assert.deepEqual(Object.entries(REFUSALS).map(([code, { name }]) => [code, name]), inContract);
});

test('the proof is the token asked for the hexadecimal call hash', async () => {
  let audience = '';
  const proof = await tokenProver({
    async getToken(value) {
      audience = value;
      return 'aa.bb.cc';
    },
  })(HASH, CALL);
  assert.equal(audience, 'ab'.repeat(32));
  assert.ok(
    proof.equals(
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Server'),
        xdr.ScVal.scvBytes(new TextEncoder().encode('aa.bb.cc')),
      ]),
    ),
  );
});

test('a failing or lying token source never leaks the token', async () => {
  const token = 'secret-header.secret-claims.secret-signature';
  const sources = [
    () => Promise.reject(new Error(`exchange of ${token} failed`)),
    () => Promise.resolve(`${token}\n`),
    () => Promise.resolve(`${'a'.repeat(4096)}.${token.replaceAll('.', '-')}.b`),
  ];
  for (const getToken of sources) {
    await assert.rejects(tokenProver({ getToken })(HASH, CALL), (error) => {
      assert.ok(error instanceof EmptyenvError);
      assert.equal(error.kind, 'token');
      assert.equal(error.retry, 'new');
      assert.doesNotMatch(inspect(error, { showHidden: true, depth: 9 }), /secret/);
      return true;
    });
  }
});

test('without Vercel the default source fails instead of falling back', async () => {
  assert.equal(vercelSigner({ account: ACCOUNT }).publicKey(), ACCOUNT);
  await assert.rejects(vercelTokenSource().getToken('audience'), { kind: 'token', retry: 'new' });
});

test('the account must be a contract address', () => {
  assert.throws(() => vercelSigner({ account: 'GBSIFNPLAS26WIQHCFCVGNB7GMHJMLAT7TDOXR2DWZGF4DS3MWHIYEPE' }), TypeError);
});

test('a simulation error keeps only its type', () => {
  const text = 'HostError: Error(Auth, InvalidAction)\n\nEvent log: data:["Server", Bytes(6579)]';
  assert.equal(hostError(text), 'Error(Auth, InvalidAction)');
  assert.equal(hostError('HostError: Error(Contract, #10) data'), 'Error(Contract, #10)');
  assert.equal(hostError('secret'), 'unknown error');
});

test('the test issuer announces itself and signs verifiable tokens', async () => {
  const lines: string[] = [];
  const issuer = createTestIssuer({ projectId: 'prj_test', announce: (line) => lines.push(line) });
  const token = await issuer.tokenSource({ environment: 'preview' }).getToken('audience');
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => line.startsWith('TEST ISSUER')));
  assert.ok(!lines.join().includes(token));

  const [header, claims, signature] = token.split('.') as [string, string, string];
  const [key] = issuer.keySet().keys;
  assert.ok(
    verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${claims}`),
      createPublicKey({ key: key!, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    ),
  );
  const decoded = JSON.parse(Buffer.from(claims, 'base64url').toString());
  assert.equal(decoded.iss, TEST_ISSUER);
  assert.equal(decoded.aud, 'audience');
  assert.equal(decoded.environment, 'preview');

  const again = createTestIssuer({ projectId: 'prj_test', key: issuer.exportKey(), announce: () => {} });
  assert.deepEqual(again.keySet(), issuer.keySet());
});

test('the test issuer does not exist in production', (t) => {
  const before = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'production';
  t.after(() => {
    if (before === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = before;
  });
  assert.throws(() => createTestIssuer({ projectId: 'prj_test' }), /production/);
});
