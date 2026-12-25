// Runs before the demo, so that one command is enough in a new clone. Plain
// JavaScript without dependencies: older versions of Node must be able to read
// the message below.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`This command needs Node 24 or later. This is Node ${process.versions.node}.`);
  process.exit(1);
}
if (!existsSync(`${root}node_modules/emptyenv/dist/index.js`) || !isUpToDate()) {
  console.log('Installing the locked dependencies with npm ci.');
  try {
    execSync('npm ci --no-audit --no-fund', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('npm ci failed. Check the network, then run the command again.');
    process.exit(1);
  }
}

/** Whether every dependency is there, in the version that this commit pins. */
function isUpToDate() {
  return ['', ...read('package.json').workspaces.map((folder) => `${folder}/`)].every((folder) => {
    const { dependencies, devDependencies } = read(`${folder}package.json`);
    return Object.entries({ ...dependencies, ...devDependencies }).every(([name, version]) => {
      // npm puts a package beside its workspace when the root holds another version.
      const place = [folder, ''].find((parent) => existsSync(`${root}${parent}node_modules/${name}/package.json`));
      return place !== undefined && read(`${place}node_modules/${name}/package.json`).version === version;
    });
  });
}

function read(path) {
  return JSON.parse(readFileSync(root + path, 'utf8'));
}
