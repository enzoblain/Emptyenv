// Runs before the demo, so that one command is enough in a new clone. Plain
// JavaScript without dependencies: older versions of Node must be able to read
// the message below.
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`The demo needs Node 24 or later. This is Node ${process.versions.node}.`);
  process.exit(1);
}
if (!existsSync(`${root}node_modules/emptyenv/dist/index.js`)) {
  console.log('First run: installing the locked dependencies with npm ci.');
  try {
    execSync('npm ci --no-audit --no-fund', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('npm ci failed. Check the network, then run the demo again.');
    process.exit(1);
  }
}
