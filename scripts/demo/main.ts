/**
 * One-command demo: `npm run demo` at the root of the repository. Exits with 1
 * if a result is not the expected one, or if testnet did not answer.
 */
import { NoAnswer } from '../../cli/shared/patiently.ts';
import { demo } from './scenario.ts';

const start = Date.now();
try {
  const passed = await demo((line) => console.log(line));
  process.exitCode = passed ? 0 : 1;
  console.log(`\nFinished in ${Math.round((Date.now() - start) / 1000)} seconds.`);
} catch (error) {
  // The message only: network errors carry their whole request.
  console.error(`\nThe demo stopped. ${error instanceof Error ? error.message : 'Unknown error.'}`);
  if (error instanceof NoAnswer) {
    console.error('The remaining cases were not tried: this says nothing about the contract.');
    console.error('Testnet may be slow. Check https://status.stellar.org, then run npm run demo again.');
  }
  // Now, and not once every other request has given up too.
  process.exit(1);
}
