/** What is read from the proofs of public payments. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, xdr } from '@stellar/stellar-sdk';
import { tokenIn } from '../shared/proofs.ts';
import { unsignedEntry } from './fake-contract.ts';
import { ACCOUNT, TOKEN } from './fake-testnet.ts';

test('a proof without a token is an error, not an empty token', () => {
  const call = new xdr.InvokeContractArgs({ contractAddress: new Address(TOKEN).toScAddress(), functionName: 'transfer', args: [] });
  assert.throws(() => tokenIn(unsignedEntry(ACCOUNT, 1n, call)), /holds no token/);
});
