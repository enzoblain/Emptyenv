#!/usr/bin/env node
// Its own file, so that the command always runs: `import.meta.main` is missing
// before Node 24.2, where a guard on it would do nothing and exit with success.
import { EmptyenvError } from 'emptyenv';
import { CliError } from './failure.ts';
import { run } from './main.ts';

try {
  await run(process.argv.slice(2));
} catch (error) {
  const expected = error instanceof CliError || error instanceof EmptyenvError;
  // The message only: network errors carry their whole request.
  const message = error instanceof Error ? error.message : 'unknown';
  console.error(expected ? message : `Unexpected error: ${message}`);
  process.exitCode = 1;
}
