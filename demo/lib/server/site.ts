import { readRules } from '../../../cli/src/account.ts';
import { patient } from './patient.ts';
import { Trouble } from './problem.ts';
import { settings, type Site } from './settings.ts';
import { status } from './status.ts';

/** @throws {Trouble} if the site is not set up */
export async function site(): Promise<Site> {
  const known = settings();
  const { token } = await patient('read the rules of the account', () => readRules(known.network, known.account));
  return { ...known, token };
}

/**
 * The site, once it is known that a correct payment would pass. The attacks need
 * that too: they compare a bad proof with a good one.
 *
 * @throws {Trouble} with the reason why not
 */
export async function readySite({ paying }: { paying: boolean }): Promise<Site> {
  const { blocked, attacksBlocked } = await patient('read the account', status);
  const reason = paying ? blocked : attacksBlocked;
  if (reason) throw new Trouble(reason.code, reason.message);
  return site();
}
