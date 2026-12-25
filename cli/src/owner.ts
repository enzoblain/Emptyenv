import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
} from 'node:crypto';
import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { CliError } from './failure.ts';

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** What an authenticator signs, as `navigator.credentials.get()` returns it. */
export interface Assertion {
  authenticatorData: Uint8Array;
  clientData: Uint8Array;
  /** `r || s`, with `s` in low form. */
  signature: Uint8Array;
}

/** What the owner is asked to approve, in words. */
export interface Request {
  title: string;
  details: [label: string, value: string][];
}

/** Holds the owner's key. */
export interface Owner {
  /** Uncompressed P-256 point, 65 bytes. */
  readonly publicKey: Uint8Array;
  approve(callHash: Uint8Array, request: Request): Promise<Assertion>;
}

/** Encodes an approval as the `Owner` proof of `docs/api.md`. */
export function ownerProof({ authenticatorData, clientData, signature }: Assertion): xdr.ScVal {
  const entries: [string, Uint8Array][] = [
    ['authenticator_data', authenticatorData],
    ['client_data', clientData],
    ['signature', signature],
  ];
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('Owner'),
    xdr.ScVal.scvMap(
      entries.map(
        ([key, value]) =>
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: nativeToScVal(value, { type: 'bytes' }) }),
      ),
    ),
  ]);
}

/**
 * Converts the DER signature of a browser to `r || s`. The host only accepts
 * the smaller of the two valid values of `s`.
 *
 * @throws {CliError} if it is not a P-256 signature
 */
export function signatureFromDer(der: Uint8Array): Uint8Array {
  const integer = (offset: number): [value: bigint, end: number] => {
    const length = der[offset + 1] ?? 0;
    const end = offset + 2 + length;
    if (der[offset] !== 0x02 || length === 0 || length > 33 || end > der.length) {
      throw new CliError('The passkey returned a signature in an unknown format.');
    }
    return [BigInt(`0x${Buffer.from(der.subarray(offset + 2, end)).toString('hex')}`), end];
  };
  if (der[0] !== 0x30 || der[1] !== der.length - 2) {
    throw new CliError('The passkey returned a signature in an unknown format.');
  }
  const [r, middle] = integer(2);
  const [s] = integer(middle);
  const low = s > P256_ORDER / 2n ? P256_ORDER - s : s;
  return Buffer.from([r, low].map((n) => n.toString(16).padStart(64, '0')).join(''), 'hex');
}

/**
 * Reads the public key of a new passkey (SubjectPublicKeyInfo).
 *
 * @throws {CliError} if it is not a P-256 key
 */
export function pointFromSpki(spki: Uint8Array): Uint8Array {
  try {
    return pointOf(createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' }));
  } catch {
    throw new CliError('The passkey does not use P-256, the only kind the contract accepts. Use another device or password manager.');
  }
}

/** Whether `assertion` was made by the holder of `publicKey`. */
export function isApprovedBy(publicKey: Uint8Array, assertion: Assertion): boolean {
  const point = Buffer.from(publicKey);
  const key = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
    },
    format: 'jwk',
  });
  return verify('sha256', signedBytes(assertion), { key, dsaEncoding: 'ieee-p1363' }, assertion.signature);
}

/**
 * **Test only.** An owner that is a key on disk instead of a passkey, so that
 * automated runs need nobody. Whoever reads the key controls the account.
 * It announces itself on stderr every time it is used.
 */
export class TestOwner implements Owner {
  readonly publicKey: Uint8Array;
  readonly #key: KeyObject;
  readonly #announce: (message: string) => void;

  /**
   * @param key - from an earlier {@link exportKey}; a new one by default
   * @param announce - receives the announcements
   */
  constructor(key?: string, announce: (message: string) => void = (message) => console.warn(message)) {
    this.#announce = announce;
    try {
      this.#key = key
        ? createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' })
        : generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
      this.publicKey = pointOf(createPublicKey(this.#key));
    } catch {
      throw new CliError('EMPTYENV_TEST_OWNER_KEY is not a base64 PKCS#8 P-256 key.');
    }
    announce('TEST OWNER: a software key owns this account, not a passkey. Never use it with real money.');
  }

  exportKey(): string {
    return this.#key.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  }

  async approve(callHash: Uint8Array, { title }: Request): Promise<Assertion> {
    this.#announce(`TEST OWNER: approving without a person: ${title}`);
    const relyingParty = createHash('sha256').update('test-owner.invalid').digest();
    const unsigned = {
      // User present and verified, which nobody checked here.
      authenticatorData: Buffer.concat([relyingParty, Buffer.from([0x05, 0, 0, 0, 0])]),
      clientData: Buffer.from(
        JSON.stringify({
          type: 'webauthn.get',
          challenge: Buffer.from(callHash).toString('base64url'),
          origin: 'https://test-owner.invalid',
        }),
      ),
    };
    return { ...unsigned, signature: signatureFromDer(sign('sha256', signedBytes(unsigned), this.#key)) };
  }
}

function signedBytes({ authenticatorData, clientData }: Omit<Assertion, 'signature'>): Buffer {
  return Buffer.concat([authenticatorData, createHash('sha256').update(clientData).digest()]);
}

function pointOf(key: KeyObject): Uint8Array {
  const { crv, x, y } = key.export({ format: 'jwk' });
  if (crv !== 'P-256' || !x || !y) throw new Error('not P-256');
  return new Uint8Array(
    Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]),
  );
}
