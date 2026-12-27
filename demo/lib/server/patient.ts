import { EmptyenvError } from 'emptyenv';
import { patiently } from '../../../cli/shared/patiently.ts';
import { Trouble } from './problem.ts';

/**
 * Repeats `work` while testnet is unreachable. An answer that would stay the
 * same ends it at once.
 */
export async function patient<T>(what: string, work: () => Promise<T>): Promise<T> {
  const result = await patiently<{ value: T } | { final: unknown }>(
    what,
    async () => {
      try {
        return { value: await work() };
      } catch (error) {
        const final = error instanceof Trouble || (error instanceof EmptyenvError && error.kind === 'token');
        if (final) return { final: error };
        throw error;
      }
    },
    () => {},
  );
  if ('final' in result) throw result.final;
  return result.value;
}
