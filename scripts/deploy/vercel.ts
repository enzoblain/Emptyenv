import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { CliError } from '../../cli/src/failure.ts';

/** Pinned: every option below was checked against this version. */
export const VERCEL_CLI = 'vercel@69.10.0';

/** They would silently replace the sign-in, the team or the project that the user confirmed. */
const OVERRIDES = ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID', 'VERCEL_AUTOMATION_BYPASS_SECRET'];
const TIMEOUT_MS = 20 * 60_000;
const LONGEST_ERROR = 2_000;

/** Arguments of every Vercel command used. The dry run prints these same lists. */
export const commands = {
  whoami: () => ['whoami', '--json'],
  /** With a method, the body comes from stdin. */
  api: (path: string, method?: 'POST' | 'PATCH') => ['api', path, ...(method ? ['-X', method, '--input', '-'] : [])],
  /** The value comes from stdin. */
  addVariable: (project: string, name: string, environments: string, type: 'config' | 'secret') => [
    'env', 'add', name, '--environment', environments, '--project', project, '--type', type, '--force', '--yes',
  ],
  listVariables: (project: string) => ['env', 'list', '--project', project, '--json'],
  deploy: (project: string, folder: string, target: 'production' | 'preview') => [
    'deploy', '--cwd', folder, '--project', project, ...(target === 'production' ? ['--prod'] : []), '--yes', '--json',
  ],
};

/** Where a deployment is served. */
export interface Deployment {
  url: string;
  productionUrl: string | undefined;
}

/**
 * The Vercel CLI, signed in by the user. This program never sees the session.
 * Secrets go through stdin, because other programs can read arguments.
 */
export class Vercel {
  /** Slug of the team that every command names. */
  scope: string | undefined;
  readonly #command: string[];
  readonly #secrets = new Set<string>();

  /** @param command - program and first arguments; tests give a fake one */
  constructor(command: string[]) {
    this.#command = command;
  }

  /** Never lets this value appear in an error message. */
  hide(secret: string): void {
    this.#secrets.add(secret);
  }

  /** Who is signed in, or undefined. The only command that never starts a sign-in by itself. */
  async whoami(): Promise<{ username: string; teams: string[]; team: string | undefined } | undefined> {
    const { code, stdout, stderr } = await this.#run(commands.whoami());
    const answer = parse(stdout) as {
      username?: string;
      team?: { slug: string } | null;
      teams?: { slug: string }[];
    } | undefined;
    if (!answer) throw new CliError(`The Vercel CLI did not start (exit code ${code}).\n${this.#clean(stderr)}`);
    if (code !== 0 || !answer.username) return undefined;
    return { username: answer.username, team: answer.team?.slug, teams: (answer.teams ?? []).map(({ slug }) => slug) };
  }

  /** Calls Vercel's REST API with the CLI's session. A body needs a method. */
  async api(path: string, method?: 'POST' | 'PATCH', body?: object): Promise<any> {
    return this.#json(commands.api(path, method), method && JSON.stringify(body ?? {}));
  }

  async addVariable(project: string, name: string, value: string, environments: string, type: 'config' | 'secret'): Promise<void> {
    if (type === 'secret') this.hide(value);
    await this.#succeed(commands.addVariable(project, name, environments, type), value);
  }

  /** Names only: the answer also holds readable values. */
  async variableNames(project: string): Promise<string[]> {
    const { envs } = (await this.#json(commands.listVariables(project))) as { envs: { key: string }[] };
    return envs.map(({ key }) => key);
  }

  async deploy(project: string, folder: string, target: 'production' | 'preview'): Promise<Deployment> {
    const answer = await this.#json(commands.deploy(project, folder, target));
    // The CLI wraps its answer when nobody can be asked a question.
    const { url, productionUrl, readyState } = answer.deployment ?? answer;
    if (typeof url !== 'string' || (readyState !== undefined && readyState !== 'READY')) {
      throw new CliError(`Vercel did not finish the deployment (${readyState ?? 'no address'}). Run the command again.`);
    }
    return { url: https(url), productionUrl: productionUrl ? https(productionUrl) : undefined };
  }

  async #json(args: string[], input?: string): Promise<any> {
    const answer = parse(await this.#succeed(args, input));
    if (answer === undefined) throw new CliError(`vercel ${args[0]} gave an answer that is not JSON.`);
    return answer;
  }

  async #succeed(args: string[], input?: string): Promise<string> {
    const { code, stdout, stderr } = await this.#run(args, input);
    if (code !== 0) {
      throw new CliError(`This command failed (exit code ${code}): vercel ${args.join(' ')}\n${this.#clean(stderr || stdout)}`);
    }
    return stdout;
  }

  #run(args: string[], input = ''): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const [program, ...first] = this.#command;
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
    for (const name of OVERRIDES) delete env[name];
    const scope = this.scope ? ['--scope', this.scope] : [];
    return new Promise((resolve, reject) => {
      // Outside the repository: a linked folder or its settings change nothing.
      const child = spawn(program!, [...first, ...args, '--non-interactive', ...scope], { cwd: tmpdir(), env, timeout: TIMEOUT_MS });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
      child.on('error', () => reject(new CliError(`${program} could not be started. Is npm installed?`)));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
      // A program that stops early closes its input: its exit code says why.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  #clean(text: string): string {
    let clean = text;
    for (const secret of this.#secrets) clean = clean.replaceAll(secret, '(hidden)');
    return clean.replace(/eyJ[\w.-]+/g, '(hidden)').trim().slice(-LONGEST_ERROR);
  }
}

/**
 * The real CLI, for a person at a terminal only. A test or a CI job that gets
 * here by mistake must not touch anyone's Vercel account.
 *
 * @throws {CliError} anywhere else
 */
export function realVercel(): Vercel {
  if (process.env.CI || process.env.NODE_TEST_CONTEXT || !process.stdin.isTTY || !process.stdout.isTTY) {
    throw new CliError('This command only runs in a terminal, with a person to confirm. To see its plan: npm run deploy -- --dry-run');
  }
  return new Vercel(['npx', '--yes', VERCEL_CLI]);
}

function parse(text: string): any {
  try {
    return JSON.parse(text.slice(Math.max(text.indexOf('{'), 0)));
  } catch {
    return undefined;
  }
}

const https = (url: string) => (url.startsWith('https://') ? url : `https://${url}`).replace(/\/$/, '');
