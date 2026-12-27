import { Keypair, xdr } from '@stellar/stellar-sdk';
import type { Stage } from '../../../cli/shared/ledger.ts';
import { readIdentity, readRules } from '../../../cli/src/account.ts';
import { formatAmount, read, readBalance } from '../../../cli/src/network.ts';
import type { Problem, Status } from '../types.ts';
import { place } from './identity.ts';
import { CAP_REACHED } from './problem.ts';
import { AMOUNT, ATTACK_AMOUNT, DECIMALS, settings, UNIT } from './settings.ts';

/** Less than this and the fee key soon cannot send: its reserve is not spendable. */
const LOWEST_FEE_BALANCE = 5n * UNIT;
const TEST_ISSUER = 'https://test-issuer.invalid/';
const NO_MONEY: Problem = { code: 'funds', message: 'The account has too little money left to pay. The owner has to refill it.' };

/** Reads the account, its balances and what stops the site, from the ledger. */
export async function readStatus(): Promise<Status> {
  const { network, account, recipient, feeKey } = settings();
  const rules = await readRules(network, account);
  const balance = (address: string) => readBalance(network, rules.token, address);
  const [symbol, accountBalance, recipientBalance, feeBalance, [issuer]] = await Promise.all([
    read(network, rules.token, 'symbol') as Promise<string>,
    balance(account),
    balance(recipient),
    nativeBalance(network.server, feeKey.publicKey()),
    readIdentity(network, account),
  ]);
  const token = `test ${symbol === 'native' ? 'XLM' : symbol}`;
  const amount = (value: bigint) => formatAmount(value, DECIMALS);

  // What stops everything comes first, then what stops a payment only.
  let attacksBlocked: Problem | undefined;
  const where = place();
  if (where === 'outside-vercel') {
    attacksBlocked = {
      code: 'setup',
      message: 'This server does not run on Vercel, so it gets no identity token. On your computer, start the site with npm run site.',
    };
  } else if ((where === 'test') !== issuer.startsWith(TEST_ISSUER)) {
    attacksBlocked = { code: 'setup', message: 'The account trusts another token issuer than the one of this site. The site must be set up again.' };
  } else if (rules.paused) {
    attacksBlocked = { code: 'paused', message: 'The owner paused this account, so nothing can be paid.' };
  } else if (feeBalance < LOWEST_FEE_BALANCE) {
    attacksBlocked = {
      code: 'fees',
      message: `The fee key has only ${amount(feeBalance)} XLM left and must be refilled before anything can be sent. The account's money is untouched.`,
    };
  } else if (accountBalance < ATTACK_AMOUNT) {
    attacksBlocked = NO_MONEY;
  } else if (rules.spent_today + ATTACK_AMOUNT > rules.daily_cap) {
    attacksBlocked = {
      code: 'cap',
      message:
        "Today's cap is used to the last unit, so the account refuses every payment before it looks at the token. It starts again at midnight UTC. Until then, see the recorded results below.",
    };
  }
  let blocked = attacksBlocked;
  if (!blocked && accountBalance < AMOUNT) blocked = NO_MONEY;
  if (!blocked && rules.spent_today + AMOUNT > rules.daily_cap) blocked = CAP_REACHED;
  return {
    account,
    recipient,
    token,
    amount: amount(AMOUNT),
    accountBalance: amount(accountBalance),
    recipientBalance: amount(recipientBalance),
    dailyCap: amount(rules.daily_cap),
    paidToday: amount(rules.spent_today),
    feeKey: feeKey.publicKey(),
    feeBalance: amount(feeBalance),
    issuer,
    blocked,
    attacksBlocked,
  };
}

/** XLM of an ordinary account, 0 if it does not exist. */
async function nativeBalance(server: Stage['network']['server'], address: string): Promise<bigint> {
  const accountId = Keypair.fromPublicKey(address).xdrPublicKey();
  const { entries } = await server.getLedgerEntries(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })));
  const value = entries[0]?.val;
  return value?.type === 'account' ? BigInt(value.value.balance) : 0n;
}
