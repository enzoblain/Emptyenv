/**
 * Loaded before Next.js by `browser.test.ts`: replaces testnet by one in memory,
 * then sets the site up on it. The keys it makes are written to the file named
 * by `KEYS_FILE`, for the test to look for them where they must not be.
 */
import { writeFileSync } from 'node:fs';
import { FakeTestnet } from '../../scripts/test/fake-testnet.ts';
import { setUp } from '../local/setup.ts';

new FakeTestnet().install();
const variables = await setUp(() => {});
writeFileSync(process.env.KEYS_FILE!, JSON.stringify(variables), { mode: 0o600 });
Object.assign(process.env, variables);
