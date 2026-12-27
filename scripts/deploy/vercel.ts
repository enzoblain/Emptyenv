import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { CliError } from '../../cli/src/failure.ts';

/** Pinned: every option below was checked against this version. */
export const VERCEL_CLI = 'vercel@69.10.0';

/** They would silently replace the sign-in, the team or the project that the user confirmed. */
const OVERRIDES = ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID', 'VERCEL_AUTOMATION_BYPASS_SECRET'];
const TIMEOUT_MS = 20 * 60_000;
const LONGEST_ERROR = 2_000;

/** Path of every request to Vercel's REST API. The dry run prints these same paths. */
export const paths = {
  search: (name: string) => `/v10/projects?search=${name}&limit=100`,
  create: '/v11/projects',
  project: (id: string) => `/v9/projects/${id}`,
  domains: (id: string) => `/v9/projects/${id}/domains?production=true&redirects=false&limit=100`,
  bypass: (id: string) => `/v1/projects/${id}/protection-bypass`,
};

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

const SIGN_IN = `You are not signed in to Vercel. Sign in with: npx ${VERCEL_CLI} login\nThen run this command again.`;
/** What the CLI says on stderr when it has no session, or lost it. */
const SIGNED_OUT = /No existing credentials|not logged in|login_required|log in again|token is not valid|missing an authentication token/i;

/**
 * The Vercel CLI, signed in by the user. This program never sees the session.
 * Secrets go through stdin, because other programs can read arguments.
 */
export class Vercel {
  /** Slug of the team that every command names. */
  scope: string | undefined;
  readonly #command: string[];
  readonly #secrets = new Set<string>();
  /** Ends the current call: at once for a deployment, when it is done for the others. */
  #finish: (() => Promise<void>) | undefined;
  #stopped = false;

  /** @param command - program and first arguments; tests give a fake one */
  constructor(command: string[]) {
    this.#command = command;
  }

  /** Never lets this value appear in an error message. */
  hide(secret: string): void {
    this.#secrets.add(secret);
  }

  /**
   * Refuses every further call here, waits for the current one, and returns a
   * CLI for the last cleanup: nothing can undo it afterwards.
   */
  async takeOver(): Promise<Vercel> {
    this.#stopped = true;
    await this.#finish?.();
    const next = new Vercel(this.#command);
    next.scope = this.scope;
    for (const secret of this.#secrets) next.hide(secret);
    return next;
  }

  /**
   * Who is signed in.
   *
   * @throws {CliError} if nobody is, with the command to run
   */
  async whoami(): Promise<{ username: string; teams: string[]; team: string | undefined }> {
    const { code, stdout, stderr } = await this.#run(commands.whoami());
    const answer = parse(stdout) as {
      username?: string;
      team?: { slug: string } | null;
      teams?: { slug: string }[];
    } | undefined;
    if (signedOut(stdout, stderr)) throw new CliError(SIGN_IN);
    if (!answer) throw new CliError(`The Vercel CLI did not start (exit code ${code}).\n${this.#explain(stdout, stderr)}`);
    // Offline, for example: signing in again would not help.
    if (code !== 0 || !answer.username) throw new CliError(`Vercel did not say who is signed in (exit code ${code}).\n${this.#explain(stdout, stderr)}`);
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

  /** @returns the address of this one deployment, which Vercel protects by default */
  async deploy(project: string, folder: string, target: 'production' | 'preview'): Promise<string> {
    const answer = await this.#json(commands.deploy(project, folder, target));
    // The CLI wraps its answer when nobody can be asked a question.
    const { url, readyState } = answer.deployment ?? answer;
    if (typeof url !== 'string' || (readyState !== undefined && readyState !== 'READY')) {
      throw new CliError(`Vercel did not finish the deployment (${readyState ?? 'no address'}). Run the command again.`);
    }
    return `https://${url.replace(/^https:\/\//, '')}`;
  }

  async #json(args: string[], input?: string): Promise<any> {
    const answer = parse(await this.#succeed(args, input));
    if (answer === undefined) throw new CliError(`vercel ${args[0]} gave an answer that is not JSON.`);
    return answer;
  }

  async #succeed(args: string[], input?: string): Promise<string> {
    const { code, stdout, stderr } = await this.#run(args, input);
    if (code !== 0) {
      if (signedOut(stdout, stderr)) throw new CliError(SIGN_IN);
      throw new CliError(`This command failed (exit code ${code}): vercel ${args.join(' ')}\n${this.#explain(stdout, stderr)}`);
    }
    return stdout;
  }

  #run(args: string[], input = ''): Promise<{ code: number | null; stdout: string; stderr: string }> {
    if (this.#stopped) return Promise.reject(new CliError('Stopped.'));
    const [program, ...first] = this.#command;
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
    // Without a session, the CLI starts a sign-in by itself when it believes
    // that an AI agent runs it, even with --non-interactive. Never in CI.
    env.CI = '1';
    for (const name of OVERRIDES) delete env[name];
    const scope = this.scope ? ['--scope', this.scope] : [];
    return new Promise((resolve, reject) => {
      // Outside the repository: a linked folder or its settings change nothing.
      const child = spawn(program!, [...first, ...args, '--non-interactive', ...scope], {
        cwd: tmpdir(),
        env,
        timeout: TIMEOUT_MS,
        // Its own group: Ctrl+C reaches this program only, which then decides.
        detached: true,
      });
      const closed = new Promise<void>((done) => child.once('close', () => done()));
      this.#finish = () => {
        try {
          if (args[0] === 'deploy' && child.pid) process.kill(-child.pid, 'SIGTERM');
        } catch {
          // It has just ended.
        }
        return closed;
      };
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
      child.on('error', () => {
        this.#finish = undefined;
        reject(new CliError(`${program} could not be started. Is npm installed?`));
      });
      child.on('close', (code) => {
        this.#finish = undefined;
        resolve({ code, stdout, stderr });
      });
      // A program that stops early closes its input: its exit code says why.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  /**
   * With --non-interactive the reason is JSON, mostly on stdout, while stderr
   * may hold only a warning. JSON without a reason is never shown: it can be an
   * answer that holds a secret not known here yet, even cut in the middle.
   */
  #explain(stdout: string, stderr: string): string {
    const { message, hint, deployment } = parse(stdout) ?? {};
    const log = deployment?.inspectorUrl && `Build log: ${deployment.inspectorUrl}`;
    const reasons: string[] = message ? [message, hint, log].filter(Boolean) : stdout.includes('{') ? [] : [stdout];
    const start: string | undefined = parse(stderr)?.message;
    const warnings = start ? `${stderr.slice(0, stderr.indexOf('{'))}${start}` : stderr.trim();
    return this.#clean([warnings, ...reasons.filter((reason) => !warnings.includes(reason))].join('\n')) || 'It gave no reason.';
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

function signedOut(stdout: string, stderr: string): boolean {
  const { loggedIn, reason } = parse(stdout) ?? {};
  return loggedIn === false || reason === 'login_required' || SIGNED_OUT.test(stderr);
}

function parse(text: string): any {
  try {
    return JSON.parse(text.slice(Math.max(text.indexOf('{'), 0)));
  } catch {
    return undefined;
  }
}
