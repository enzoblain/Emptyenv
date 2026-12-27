/** What can be typed after the command, and how it is explained. */
import { parseArgs } from 'node:util';
import { CliError } from './failure.ts';

/** How this command is started from a clone: the package is not published. */
export const COMMAND = 'npm run emptyenv --';

export const HELP = `Creates and manages Emptyenv accounts. Testnet only.

  ${COMMAND} create --project <prj_...> --team <slug> --cap <amount> --recipient <address>
  ${COMMAND} <command> [--account <C...>]

Create
  --project <id>        Vercel project ID (Settings, General)
  --team <slug>         Vercel team slug; its published keys are downloaded
  --environment <name>  only "production", the default: the contract refuses the others
  --cap <amount>        most the server can pay per UTC day, for example 5
  --recipient <address> who the server can pay; repeat it for several
  --token <token>       native (default, test XLM), CODE:ISSUER or a contract address
  --key-delay <hours>   wait before a new issuer key is trusted, 1 to 720 (default 24)
  --owner <kind>        passkey (default) or test, a software key for automated runs only
  --test-issuer         trust a local test issuer instead of Vercel
  --wasm <file>         upload this contract instead of using the code on testnet

Commands on an account (default: EMPTYENV_ACCOUNT_ID)
  status                              show the rules
    --recipient <address>             also say whether the server can pay it; repeat it for several
    --kid <id>                        also say whether this issuer key is trusted
  fund --amount <amount>              send tokens from the fee key
  pause | resume                      owner: stop or restart server payments
  set-cap --cap <amount>              owner: change the daily cap
  allow | disallow --recipient <a>    owner: change who the server can pay
  add-keys                            owner: trust the keys Vercel published since
  remove-key --kid <id>               owner: stop trusting an issuer key
  withdraw --to <a> --amount <amount> owner: take money out

Keys are read from the environment, never from options. Missing testnet keys are
generated in .emptyenv/, which git ignores. The fee key pays network fees and has
no right over an account's money.
`;

const SEE_OPTIONS = `Run ${COMMAND} --help for the options.`;

const options = {
  account: { type: 'string' },
  amount: { type: 'string' },
  cap: { type: 'string' },
  environment: { type: 'string', default: 'production' },
  help: { type: 'boolean', short: 'h' },
  'key-delay': { type: 'string', default: '24' },
  kid: { type: 'string' },
  owner: { type: 'string' },
  project: { type: 'string' },
  recipient: { type: 'string', multiple: true },
  team: { type: 'string' },
  'test-issuer': { type: 'boolean' },
  to: { type: 'string' },
  token: { type: 'string', default: 'native' },
  wasm: { type: 'string' },
} as const;

/** The options as typed, with their defaults. */
export type Values = ReturnType<typeof parse>['values'];

function parse(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch (error) {
    throw new CliError(`${(error as Error).message}\n${SEE_OPTIONS}`);
  }
}

/**
 * Reads a command line.
 *
 * @returns undefined if it asks for the help
 * @throws {CliError} if an option is unknown or a word is left over
 */
export function readCommandLine(args: string[]): { command: string; values: Values } | undefined {
  const { values, positionals } = parse(args);
  const [command, ...extra] = positionals;
  if (values.help || !command) return undefined;
  if (extra.length > 0) throw new CliError(`Unexpected "${extra[0]}". ${SEE_OPTIONS}`);
  return { command, values };
}

/** @throws {CliError} if the option is missing */
export function required(values: Values, name: 'amount' | 'cap' | 'kid' | 'project' | 'to'): string {
  const value = values[name];
  if (!value) throw new CliError(`Add --${name}. ${SEE_OPTIONS}`);
  return value;
}
