/**
 * Loaded before Next.js by `browser.test.ts`: replaces testnet by one in memory,
 * then sets the site up on it. The keys it makes are written to the file named
 * by `KEYS_FILE`, for the test to look for them where they must not be. Any
 * message from the test is answered with the money paid today, in whole units,
 * read from the account itself: the site's own answers can be a few seconds old.
 */
import { writeFileSync } from 'node:fs';
import { scValToNative } from '@stellar/stellar-sdk';
import { FakeTestnet } from '../../cli/test/shared/fake-testnet.ts';
import { setUp } from '../local/setup.ts';

const testnet = new FakeTestnet();
testnet.install();
const variables = await setUp(() => {});
writeFileSync(process.env.KEYS_FILE!, JSON.stringify(variables), { mode: 0o600 });
Object.assign(process.env, variables);
process.on('message', () => process.send!(Number(scValToNative(testnet.account.read('rules', [])!).spent_today / 10_000_000n)));
