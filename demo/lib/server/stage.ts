import { Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { EmptyenvError } from 'emptyenv';
import { formatAmount, read, readBalance, testnet } from '../../../cli/src/network.ts';
import { readIdentity, readRules } from '../../../cli/src/account.ts';
import type { Stage } from '../../../cli/shared/ledger.ts';
import { patiently } from '../../../cli/shared/patiently.ts';
import type { Problem, Status } from '../types.ts';
import { place } from './identity.ts';
import { CAP_REACHED, Trouble } from './problem.ts';

/** Every asset contract of Stellar uses 7 decimals. */
export const DECIMALS = 7;
const UNIT = 10n ** BigInt(DECIMALS);
/** Fixed here, and never read from a request. */
export const AMOUNT = UNIT;
/**
 * Asked by the attacks. An account checks its cap before the token, so a thief
 * needs room under the cap to be refused for his token. The daily cap must not
 * be a whole number: payments of {@link AMOUNT} then always leave this much,
 * by the contract's own count, however many are held or sent at once.
 */
export const ATTACK_AMOUNT = UNIT / 10n;
/** Less than this and the fee key soon cannot send: its reserve is not spendable. */
const LOWEST_FEE_BALANCE = 5n * UNIT;
const TEST_ISSUER = 'https://test-issuer.invalid/';
const NO_MONEY: Problem = { code: 'funds', message: 'The account has too little money left to pay. The owner has to refill it.' };
const STATUS_KEPT_MS = 3_000;
/** About twelve hours. RPC servers read at most 10,000 ledgers for one request. */
const HALF_DAY_LEDGERS = 8_640;

/** The account of the site, and the only address that it pays. */
export interface Site extends Stage {
  recipient: string;
}

/** The network, the fee key and the addresses, from the environment. */
type Settings = Omit<Site, 'token'>;

/** @throws {Trouble} if a variable is missing or wrong; it is named, never shown */
export function settings(): Settings {
  const { EMPTYENV_ACCOUNT_ID: account = '', DEMO_RECIPIENT: recipient = '', FEE_PAYER_SECRET_KEY: secret = '' } = process.env;
  const wrong = [
    !StrKey.isValidContract(account) && 'EMPTYENV_ACCOUNT_ID',
    !StrKey.isValidEd25519PublicKey(recipient) && 'DEMO_RECIPIENT',
    !StrKey.isValidEd25519SecretSeed(secret) && 'FEE_PAYER_SECRET_KEY',
  ].filter(Boolean);
  if (wrong.length > 0) {
    throw new Trouble('setup', `This site is not set up: ${wrong.join(', ')} is missing or wrong. See docs/demo-site.md.`);
  }
  let network;
  try {
    network = testnet();
  } catch {
    throw new Trouble('setup', 'This site only works on Stellar testnet. Leave STELLAR_NETWORK_PASSPHRASE empty, and STELLAR_RPC_URL empty or an https address.');
  }
  return { network, account, recipient, feeKey: Keypair.fromSecret(secret) };
}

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

let queue: Promise<unknown> = Promise.resolve();

/**
 * Sends one transaction after the other on this instance: they all take the fee
 * key's next sequence number, and two at once would make one start again.
 */
export function inTurn<T>(send: () => Promise<T>): Promise<T> {
  const mine = queue.then(send);
  queue = mine.catch(() => {});
  return mine;
}

let latest: { status: Promise<Status>; until: number } | undefined;

/** Reads the site's state from the ledger. Requests close together share one answer. */
export function status(): Promise<Status> {
  if (!latest || Date.now() > latest.until) {
    const status = readStatus();
    const entry = { status, until: Date.now() + STATUS_KEPT_MS };
    latest = entry;
    status.catch(() => {
      if (latest === entry) latest = undefined;
    });
  }
  return latest.status;
}

/** Forgets the shared answer, once a payment changed it. */
export function forgetStatus(): void {
  latest = undefined;
}

async function readStatus(): Promise<Status> {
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

/** A payment of the site, found on the ledger. */
export interface Payment {
  transaction: string;
  /** Ledger close time, UTC. */
  at: string;
}

/**
 * Payments of the last half day, or of the one before if there is none, the
 * latest first. Once the cap is reached, today's payments can be that old. They
 * are read from the ledger's events, as anyone can.
 */
export async function recentPayments(where: Site): Promise<Payment[]> {
  const { sequence } = await where.network.server.getLatestLedger();
  const middle = Math.max(1, sequence - HALF_DAY_LEDGERS);
  const latest = await paymentsFrom(where, middle);
  if (latest.length > 0 || middle === 1) return latest;
  return paymentsFrom(where, Math.max(1, middle - HALF_DAY_LEDGERS), middle);
}

/** Payments from a ledger, up to another one that is left out. */
async function paymentsFrom({ network, account, token, recipient }: Site, startLedger: number, endLedger?: number): Promise<Payment[]> {
  const topic = (value: xdr.ScVal) => value.toXdr('base64');
  const { events } = await network.server.getEvents({
    startLedger,
    ...(endLedger !== undefined && { endLedger }),
    filters: [
      {
        type: 'contract',
        contractIds: [token],
        topics: [
          [
            topic(nativeToScVal('transfer', { type: 'symbol' })),
            topic(new Address(account).toScVal()),
            topic(new Address(recipient).toScVal()),
            '*',
          ],
        ],
      },
    ],
    // The daily cap allows far fewer.
    limit: 1_000,
  });
  return events
    .filter(({ value }) => scValToNative(value) === AMOUNT)
    .map(({ txHash, ledgerClosedAt }) => ({ transaction: txHash, at: ledgerClosedAt }))
    .reverse();
}
