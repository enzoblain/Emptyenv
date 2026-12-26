/**
 * Proofs that an account must refuse. They are made here and not in the SDK:
 * no application should be able to build one by accident.
 */
import { createHash, createPrivateKey, type KeyObject, privateEncrypt, constants, sign } from 'node:crypto';
import { type Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { Prover, TokenSource } from 'emptyenv';
import type { TestIssuer } from 'emptyenv/testing';
import { type Owner, ownerProof } from '../../cli/src/owner.ts';
import { describeCall } from '../../cli/src/owner-action.ts';

/** DER prefix of a SHA-256 `DigestInfo` (RFC 8017, section 9.2, note 1). */
const DIGEST_INFO = Buffer.from('3031300d060960864801650304020105000420', 'hex');
const RSA_BYTES = 256;
const XLM_DECIMALS = 7;

/** The private key of a test issuer. */
export function signingKey(issuer: TestIssuer): KeyObject {
  return createPrivateKey({ key: Buffer.from(issuer.exportKey(), 'base64'), format: 'der', type: 'pkcs8' });
}

/** Correct tokens whose claims, as JSON text, are changed before `key` signs them. */
export function rewritten(source: TokenSource, key: KeyObject, change: (claims: string) => string): TokenSource {
  return {
    async getToken(audience) {
      const [header, claims] = (await source.getToken(audience)).split('.');
      const changed = Buffer.from(change(Buffer.from(claims!, 'base64url').toString())).toString('base64url');
      const input = `${header}.${changed}`;
      return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
    },
  };
}

/**
 * Correct tokens with a badly padded signature: short padding, then the right
 * hash, then garbage (Bleichenbacher, 2006). A verifier that reads the padding
 * instead of comparing all of it accepts this, and with a small exponent anyone
 * could forge it.
 */
export function badlyPadded(source: TokenSource, key: KeyObject): TokenSource {
  return {
    async getToken(audience) {
      const input = (await source.getToken(audience)).split('.').slice(0, 2).join('.');
      const start = Buffer.concat([
        Buffer.from([0, 1]),
        Buffer.alloc(8, 0xff),
        Buffer.from([0]),
        DIGEST_INFO,
        createHash('sha256').update(input).digest(),
      ]);
      const block = Buffer.concat([start, Buffer.alloc(RSA_BYTES - start.length, 0xaa)]);
      const signature = privateEncrypt({ key, padding: constants.RSA_NO_PADDING }, block);
      return `${input}.${signature.toString('base64url')}`;
    },
  };
}

/** The server's proof with an empty token: what a server without Vercel can say. */
export const noToken: Prover = async () =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Server'), xdr.ScVal.scvBytes(new Uint8Array())]);

/** An owner's approval, well formed whoever `owner` is. */
export function approvedBy(owner: Owner): Prover {
  return async (callHash, call) => ownerProof(await owner.approve(callHash, describeCall(call, XLM_DECIMALS)));
}

/**
 * A signature by a Stellar key, in the form an ordinary account expects. An
 * Emptyenv account has no such proof, so it never gets to check the signature.
 */
export function signedBy(key: Keypair): Prover {
  return async (callHash) =>
    nativeToScVal([
      nativeToScVal(
        { public_key: key.rawPublicKey(), signature: key.sign(callHash) },
        { type: { public_key: ['symbol', 'bytes'], signature: ['symbol', 'bytes'] } },
      ),
    ]);
}

/** Reads the token out of a server's proof, as anyone can on the public ledger. */
export function tokenIn(entry: xdr.SorobanAuthorizationEntry): string {
  const { credentials } = entry;
  if (credentials.type === 'sorobanCredentialsAddress' || credentials.type === 'sorobanCredentialsAddressV2') {
    const { signature } = credentials.value;
    const token = signature.type === 'scvVec' ? signature.vec?.[1] : undefined;
    if (token?.type === 'scvBytes') return Buffer.from(token.bytes.toBytes()).toString('ascii');
  }
  throw new TypeError('the entry holds no token');
}
