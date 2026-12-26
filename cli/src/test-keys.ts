/**
 * **Test only.** Software keys that stand in for Vercel and for the owner's
 * passkey in automated runs. The first use makes them, the store keeps them.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { createTestIssuer } from 'emptyenv/testing';
import { CliError } from './failure.ts';
import { readKeySet, type SigningKey } from './issuer.ts';
import { type Assertion, type Owner, pointOf, type Request, signatureFromDer, signedBytes } from './owner.ts';
import type { Store } from './store.ts';

/** A local issuer whose tokens the account will trust instead of Vercel's. */
export function testIssuer(projectId: string, store: Store): { issuer: string; keys: SigningKey[] } {
  const saved = process.env.EMPTYENV_TEST_ISSUER_KEY;
  const issuer = createTestIssuer({ projectId, ...(saved && { key: saved }) });
  if (!saved) store.addSecret('EMPTYENV_TEST_ISSUER_KEY', issuer.exportKey());
  return { issuer: issuer.issuer, keys: readKeySet(issuer.keySet()) };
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

/** The owner whose key the environment or the store holds. */
export function testOwner(store: Store): TestOwner {
  const saved = process.env.EMPTYENV_TEST_OWNER_KEY;
  const owner = new TestOwner(saved);
  if (!saved) store.addSecret('EMPTYENV_TEST_OWNER_KEY', owner.exportKey());
  return owner;
}
