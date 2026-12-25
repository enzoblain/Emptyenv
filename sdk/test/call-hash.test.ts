import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Address, authorizeEntry, hash, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { callHash, callHashPreimage, readCall } from '../src/call-hash.ts';
import { accountSigner } from '../src/signer.ts';

interface Case {
  name: string;
  networkPassphrase: string;
  account: string;
  contract: string;
  function: string;
  args: { type: string; value: string | boolean }[];
  nonce: string;
  signatureExpirationLedger: number;
  signaturePayload: string;
  preimage: string;
  callHash: string;
  challenge: string;
}

const { cases } = JSON.parse(
  readFileSync(new URL('../../contracts/call-hash.json', import.meta.url), 'utf8'),
) as { cases: Case[] };

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

function argument({ type, value }: Case['args'][number]): xdr.ScVal {
  if (type === 'address') return new Address(String(value)).toScVal();
  if (type === 'bool') return xdr.ScVal.scvBool(value === true);
  assert.equal(type, 'i128');
  return nativeToScVal(BigInt(value), { type: 'i128' });
}

function invocation(example: Case, subInvocations: xdr.SorobanAuthorizedInvocation[] = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(example.contract).toScAddress(),
        functionName: example.function,
        args: example.args.map(argument),
      }),
    ),
    subInvocations,
  });
}

function entry(example: Case, root = invocation(example)) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(example.account).toScAddress(),
        nonce: BigInt(example.nonce),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: root,
  });
}

test('the shared file has examples', () => assert.ok(cases.length >= 4));

for (const example of cases) {
  test(`shared example: ${example.name}`, () => {
    const call = {
      networkId: hash(new TextEncoder().encode(example.networkPassphrase)),
      signaturePayload: Buffer.from(example.signaturePayload, 'hex'),
      account: example.account,
      contract: example.contract,
      functionName: example.function,
      args: example.args.map(argument),
    };
    assert.equal(hex(callHashPreimage(call)), example.preimage);
    assert.equal(hex(callHash(call)), example.callHash);
    assert.equal(Buffer.from(callHash(call)).toString('base64url'), example.challenge);
  });

  test(`through authorizeEntry of stellar-sdk: ${example.name}`, async () => {
    let proved = '';
    const signer = accountSigner(example.account, async (callHash) => {
      proved = hex(callHash);
      return xdr.ScVal.scvVoid();
    });
    await authorizeEntry(
      entry(example),
      signer,
      example.signatureExpirationLedger,
      example.networkPassphrase,
    );
    assert.equal(proved, example.callHash);
  });
}

test('refuses an authorization that hides a second call', () => {
  const example = cases[0]!;
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: new Uint8Array(32),
      nonce: 1n,
      signatureExpirationLedger: 1,
      invocation: invocation(example, [invocation(example)]),
    }),
  );
  assert.throws(() => readCall(preimage, new Uint8Array(32), example.account), /one contract call/);
});
