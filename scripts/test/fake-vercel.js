// Stands in for the Vercel CLI. It keeps its projects in a folder, notes every
// call, and refuses any option that the real command was not checked to accept.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OPTIONS = {
  whoami: ['--json'],
  api: ['-X', '--input'],
  'env add': ['--environment', '--project', '--type', '--force', '--yes'],
  'env list': ['--project', '--json'],
  deploy: ['--cwd', '--project', '--prod', '--yes', '--json'],
};
const FLAGS = ['--json', '--force', '--yes', '--prod', '--non-interactive'];
const FORBIDDEN = ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID', 'VERCEL_AUTOMATION_BYPASS_SECRET'];

const folder = process.env.FAKE_VERCEL;
const file = join(folder, 'state.json');
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const input = readFileSync(0, 'utf8');

const values = {};
const words = [];
for (let i = 0; i < args.length; i += 1) {
  if (!args[i].startsWith('-')) words.push(args[i]);
  else if (FLAGS.includes(args[i])) values[args[i]] = true;
  else values[args[i]] = args[(i += 1)];
}
const command = words[0] === 'env' ? `env ${words[1]}` : words[0];
appendFileSync(join(folder, 'calls.jsonl'), `${JSON.stringify({ command, args, input })}\n`);

function fail(message) {
  console.error(message);
  process.exit(1);
}
/** With --non-interactive, every command but `api` gives its reason on stdout, and only warnings on stderr. */
function refuse(reason, message, more = {}) {
  if (command === 'api') fail(`Error: ${message}`);
  console.error('WARN! a warning that is not the reason');
  console.log(JSON.stringify({ status: 'error', reason, message, ...more, next: [{ command: 'vercel '.repeat(500), when: 'retry' }] }, null, 2));
  process.exit(1);
}
function answer(value) {
  writeFileSync(file, JSON.stringify(state));
  console.log(JSON.stringify(value));
  process.exit(0);
}

for (const name of Object.keys(values)) {
  if (![...(OPTIONS[command] ?? []), '--non-interactive', '--scope'].includes(name)) fail(`unknown option ${name}`);
}
if (!values['--non-interactive']) fail('would ask a question');
if (FORBIDDEN.some((name) => process.env[name])) fail('took its settings from the environment');
if (command === 'whoami') {
  // The launcher could not download the program: JSON, but on stderr.
  if (state.notDownloaded) fail(`npm warn a warning\n${JSON.stringify({ status: 'error', reason: 'launcher', message: 'The program could not be downloaded' })}`);
  if (state.offline) refuse('network_error', 'Could not reach the Vercel API');
  if (state.user) answer(state.user);
  console.log(JSON.stringify({ loggedIn: false }));
  process.exit(1);
}
// The real one starts a sign-in here if it believes that an AI agent runs it.
if (!state.user) {
  if (!process.env.CI) writeFileSync(join(folder, 'sign-in-started'), '');
  fail('Error: No existing credentials found. Please run `vercel login` or pass "--token"');
}
if (state.signsOutAt === command) {
  if (command === 'api') fail('Error: The request is missing an authentication token (403)');
  refuse('login_required', 'The saved login is not valid or has expired.');
}
if (values['--scope'] !== 'my-team') fail('wrong team');
if (state.fails && (state.fails === command || input.includes(state.fails))) {
  refuse('failed', `${command} failed: ${input}`, command === 'deploy' && { hint: 'a hint about the build', deployment: { inspectorUrl: 'https://vercel.com/my-team/build-log' } });
}

/** The real API refuses a field that it does not know. */
const PROJECT_FIELDS = ['name', 'framework', 'rootDirectory', 'nodeVersion', 'oidcTokenConfig', 'sourceFilesOutsideRootDirectory', 'autoExposeSystemEnvs'];
const ONLY_AFTER_CREATION = ['nodeVersion', 'sourceFilesOutsideRootDirectory', 'autoExposeSystemEnvs'];
function projectBody(creation) {
  const settings = body();
  const unknown = Object.keys(settings).find((name) => !PROJECT_FIELDS.includes(name) || (creation && ONLY_AFTER_CREATION.includes(name)));
  if (unknown) fail(`Error: Invalid request: should NOT have additional property \`${unknown}\`. (400)`);
  return settings;
}
const find = (id) => state.projects.find((project) => project.id === id) ?? fail('no such project');
const body = () => JSON.parse(input);

if (command === 'api') {
  const [path, query] = words[1].split('?');
  const method = values['-X'] ?? 'GET';
  if (method === 'GET' && path === '/v10/projects') {
    const search = new URLSearchParams(query).get('search');
    answer({ projects: state.projects.filter(({ name }) => name.includes(search)) });
  }
  if (method === 'POST' && path === '/v11/projects') {
    const { name } = projectBody(true);
    if (state.projects.some((project) => project.name === name)) fail('409 conflict');
    const project = { ...body(), id: name.includes('spike') ? 'prj_spike' : 'prj_site', createdAt: Date.now(), env: {}, bypass: {} };
    state.projects.push(project);
    if (state.losesCreation) {
      state.losesCreation = false;
      writeFileSync(file, JSON.stringify(state));
      fail('socket closed');
    }
    answer(project);
  }
  const [, id, rest] = /^\/v\d+\/projects\/([^/]+)(\/.*)?$/.exec(path) ?? fail('unknown path');
  const project = find(id);
  if (method === 'PATCH' && rest === '/protection-bypass') {
    const { generate, revoke } = body();
    if (generate) project.bypass[`${'b'.repeat(31)}${Object.keys(project.bypass).length}`] = { scope: 'automation-bypass', note: generate.note };
    if (revoke && !state.ignoresRevocation) delete project.bypass[revoke.secret];
    // Unless told otherwise, a revoked secret is replaced by a new one.
    if (revoke && revoke.regenerate !== false) project.bypass[`${'c'.repeat(31)}0`] = { scope: 'automation-bypass' };
    if (generate && state.diesAfterAnswer) {
      writeFileSync(file, JSON.stringify(state));
      console.error('WARN! a warning');
      const text = JSON.stringify({ protectionBypass: project.bypass });
      console.log(state.diesAfterAnswer === 'cut' ? text.slice(0, -5) : text);
      process.exit(1);
    }
    if (generate && state.losesAccess) {
      state.losesAccess = false;
      writeFileSync(file, JSON.stringify(state));
      fail('socket closed');
    }
    answer({ protectionBypass: project.bypass });
  }
  if (method === 'PATCH' && !rest) {
    Object.assign(project, projectBody(false));
    answer(project);
  }
  const { bypass, env, ...rest2 } = project;
  if (rest === '/domains') {
    answer({
      domains: [
        { name: 'pending.example.com', verified: false },
        { name: 'pending.vercel.app', verified: false },
        { name: 'old.vercel.app', verified: true, redirect: `${project.name}.vercel.app` },
        { name: 'demo.example.com', verified: true },
        { name: `${project.name}.vercel.app`, verified: true, redirect: null, gitBranch: null },
      ],
    });
  }
  // Shorter than the public one, and behind the sign-in.
  answer({ ...rest2, protectionBypass: bypass, targets: { production: { alias: ['x-team.vercel.app', `${project.name}.vercel.app`] } } });
}
if (command === 'env add') {
  if (input === '') fail('no value on stdin');
  find(values['--project']).env[words[2]] = { value: input, environments: values['--environment'], type: values['--type'] };
  writeFileSync(file, JSON.stringify(state));
  console.error(`Added Environment Variable ${words[2]}`);
  process.exit(0);
}
if (command === 'env list') {
  answer({ envs: Object.entries(find(values['--project']).env).map(([key, { value, type }]) => ({ key, value: type === 'secret' ? undefined : value })) });
}
if (command === 'deploy') {
  if (state.hangs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
  const project = find(values['--project']);
  const from = values['--cwd'];
  if (project.rootDirectory && !existsSync(join(from, project.rootDirectory))) fail('no root directory');
  const target = values['--prod'] ? 'production' : 'preview';
  state.deployments.push({ project: project.name, target, files: readdirSync(from, { recursive: true }) });
  const url = `https://${project.name}-${state.deployments.length}.vercel.app`;
  answer({ status: 'ok', deployment: { id: 'dpl_1', url, productionUrl: 'https://x-team.vercel.app', readyState: 'READY', target } });
}
fail(`unknown command ${command}`);
