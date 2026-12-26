import { create } from './create.ts';
import { manage } from './manage.ts';
import { HELP, readCommandLine } from './options.ts';
import { PasskeyPage } from './passkey.ts';
import { Store } from './store.ts';

/**
 * Runs one command.
 *
 * @param args - command line, without the program
 * @param store - where generated keys and account records are kept
 * @param page - where the owner uses a passkey
 * @returns the account's address, or undefined after `--help`
 * @throws {CliError | EmptyenvError} with a message meant for the user
 */
export async function run(
  args: string[],
  store = new Store(),
  page = new PasskeyPage(),
): Promise<string | undefined> {
  const line = readCommandLine(args);
  if (!line) {
    console.log(HELP);
    return undefined;
  }
  const { command, values } = line;
  store.load();
  let outcome = 'The command failed';
  try {
    const account = await (command === 'create' ? create(values, store, page) : manage(command, values, store, page));
    outcome = 'Done';
    return account;
  } finally {
    await page.close(outcome);
  }
}
