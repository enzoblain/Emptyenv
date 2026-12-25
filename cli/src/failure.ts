/** An expected failure: its message is shown alone, without a stack trace. */
export class CliError extends Error {
  override readonly name = 'CliError';
}
