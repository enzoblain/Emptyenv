/**
 * **Test only.** Software keys that stand in for Vercel and for the owner's
 * passkey in automated runs. The first use makes them, the store keeps them.
 */
import { createTestIssuer } from 'emptyenv/testing';
import { readKeySet, type SigningKey } from './issuer.ts';
import { TestOwner } from './owner.ts';
import type { Store } from './store.ts';

/** A local issuer whose tokens the account will trust instead of Vercel's. */
export function testIssuer(projectId: string, store: Store): { issuer: string; keys: SigningKey[] } {
  const saved = process.env.EMPTYENV_TEST_ISSUER_KEY;
  const issuer = createTestIssuer({ projectId, ...(saved && { key: saved }) });
  if (!saved) store.addSecret('EMPTYENV_TEST_ISSUER_KEY', issuer.exportKey());
  return { issuer: issuer.issuer, keys: readKeySet(issuer.keySet()) };
}

/** An owner that approves without a person. */
export function testOwner(store: Store): TestOwner {
  const saved = process.env.EMPTYENV_TEST_OWNER_KEY;
  const owner = new TestOwner(saved);
  if (!saved) store.addSecret('EMPTYENV_TEST_OWNER_KEY', owner.exportKey());
  return owner;
}
