import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** What the site is built from. */
export const SITE_FILES = ['package.json', 'package-lock.json', 'tsconfig.base.json', 'sdk', 'cli', 'scripts', 'demo', 'contracts'];

/** Files that git follows, sorted. Local keys and settings are never among them. */
export function trackedFiles(root: string, paths: string[]): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', ...paths], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file && existsSync(join(root, file)))
    .sort();
}

/** Changes when the content to deploy changes. */
export function fingerprint(root: string, files: string[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`${file}\0${createHash('sha256').update(readFileSync(join(root, file))).digest('hex')}\0`);
  }
  return hash.digest('hex');
}

/**
 * Copies files to a temporary folder for the time of `work`. Vercel uploads a
 * whole folder: this one holds no `.emptyenv`, no `.env` and no git history.
 */
export async function withCopy<T>(root: string, files: string[], work: (folder: string) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-deploy-'));
  try {
    for (const file of files) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      cpSync(join(root, file), join(folder, file));
    }
    return await work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
