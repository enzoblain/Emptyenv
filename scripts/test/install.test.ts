import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const INSTALL = join(ROOT, 'scripts/demo/install.js');
let clone: string;

/** A clone where everything is installed, and an `npm` that only says it ran. */
beforeEach(() => {
  clone = mkdtempSync(join(tmpdir(), 'emptyenv-install-test-'));
  write('package.json', { workspaces: ['site'], devDependencies: { compiler: '7.1.2' } });
  write('site/package.json', { dependencies: { framework: '16.5.3' } });
  write('node_modules/compiler/package.json', { version: '7.1.2' });
  write('node_modules/framework/package.json', { version: '16.5.3' });
  write('node_modules/emptyenv/src/index.ts', '');
  write('node_modules/emptyenv/dist/index.js', '');
  write('bin/npm', '#!/bin/sh\necho "$@" > ran\n');
  chmodSync(join(clone, 'bin/npm'), 0o755);
  mkdirSync(join(clone, 'scripts/demo'), { recursive: true });
  cpSync(INSTALL, join(clone, 'scripts/demo/install.js'));
});

afterEach(() => rmSync(clone, { recursive: true, force: true }));

test('a complete clone is left alone', () => assert.equal(ran(), undefined));

test('a new clone is installed', () => {
  rmSync(join(clone, 'node_modules'), { recursive: true });
  assert.match(ran() ?? '', /^ci /);
});

test('a dependency added since the last install is installed', () => {
  rmSync(join(clone, 'node_modules/framework'), { recursive: true });
  assert.match(ran() ?? '', /^ci /);
});

test('a dependency whose version changed since is installed again', () => {
  write('node_modules/framework/package.json', { version: '16.0.0' });
  assert.match(ran() ?? '', /^ci /);
});

test('a dependency that npm put in the folder of its workspace is found', () => {
  write('node_modules/framework/package.json', { version: '15.0.0' });
  write('site/node_modules/framework/package.json', { version: '16.5.3' });
  assert.equal(ran(), undefined);
});

test('an SDK that changed since its last build is built again, not installed', () => {
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(clone, 'node_modules/emptyenv/src/index.ts'), later, later);
  assert.equal(ran(), 'run build');
});

for (const folder of ['sdk', 'cli']) {
  test(`with the build settings of ${folder}, a failed build is never taken for a good one`, () => {
    // As npm links a workspace, with the real compiler behind `npm run build`.
    rmSync(join(clone, 'node_modules/emptyenv'), { recursive: true });
    write('sdk/package.json', { type: 'module' });
    write('sdk/dist/index.js', 'the last good build');
    symlinkSync('../sdk', join(clone, 'node_modules/emptyenv'));
    symlinkSync(join(ROOT, 'node_modules/@types'), join(clone, 'node_modules/@types'));
    cpSync(join(ROOT, folder, 'tsconfig.build.json'), join(clone, 'sdk/tsconfig.build.json'));
    cpSync(join(ROOT, 'tsconfig.base.json'), join(clone, 'tsconfig.base.json'));
    write('bin/npm', `#!/bin/sh\nexec "${join(ROOT, 'node_modules/.bin/tsc')}" -p sdk/tsconfig.build.json\n`);
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(clone, 'sdk/dist/index.js'), old, old);
    const built = () => readFileSync(join(clone, 'sdk/dist/index.js'), 'utf8');

    write('sdk/src/index.ts', 'export const amount: number = "one";\n');
    for (const start of ['first', 'second']) {
      assert.equal(install().status, 1, `${start} start`);
      assert.equal(built(), 'the last good build');
    }
    write('sdk/src/index.ts', 'export const amount: number = 1;\n');
    const { status, stdout } = install();
    assert.equal(status, 0, stdout);
    assert.match(built(), /amount = 1/);
  });
}

/** What `npm` was asked to do, if anything. */
function ran(): string | undefined {
  const { status, stderr } = install();
  assert.equal(status, 0, stderr);
  try {
    return readFileSync(join(clone, 'ran'), 'utf8').trim();
  } catch {
    return undefined;
  }
}

function install() {
  const PATH = `${join(clone, 'bin')}:${process.env.PATH}`;
  return spawnSync(process.execPath, [join(clone, 'scripts/demo/install.js')], {
    env: { ...process.env, PATH },
    encoding: 'utf8',
  });
}

function write(path: string, content: object | string): void {
  mkdirSync(dirname(join(clone, path)), { recursive: true });
  writeFileSync(join(clone, path), typeof content === 'string' ? content : JSON.stringify(content));
}
