import { Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { EmptyenvError } from 'emptyenv';
import { formatAmount, read, testnet } from '../../../cli/src/network.ts';
import { readIdentity, readRules } from '../../../cli/src/account.ts';
import { patiently, type Stage } from '../../../scripts/demo/ledger.ts';
import type { Problem, Status } from '../types.ts';
import { place } from './identity.ts';
import { Trouble } from './problem.ts';

/** Every asset contract of Stellar uses 7 decimals. */
export const DECIMALS = 7;
const UNIT = 10n ** BigInt(DECIMALS);
/** Fixed here, and never read from a request. */
export const AMOUNT = UNIT;
/**
 * Part of the daily cap that payouts leave alone. Without it, a thief would be
 * refused at the end of the day for the cap, and not for his proof.
 */
const RESERVE = UNIT;
/** Less than this and the fee key soon cannot send: its reserve is not spendable. */
const LOWEST_FEE_BALANCE = 5n * UNIT;
const TEST_ISSUER = 'https://test-issuer.invalid/';
const STATUS_KEPT_MS = 3_000;
/** About twelve hours, well within the seven days that RPC servers keep. */
const RECENT_LEDGERS = 8_640;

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
  const balance = (address: string) =>
    read(network, rules.token, 'balance', [new Address(address).toScVal()]) as Promise<bigint>;
  const [symbol, accountBalance, recipientBalance, feeBalance, [issuer]] = await Promise.all([
    read(network, rules.token, 'symbol') as Promise<string>,
    balance(account),
    balance(recipient),
    nativeBalance(network.server, feeKey.publicKey()),
    readIdentity(network, account),
  ]);
  const token = `test ${symbol === 'native' ? 'XLM' : symbol}`;
  const amount = (value: bigint) => formatAmount(value, DECIMALS);

  let blocked: Problem | undefined;
  const where = place();
  if (where === 'outside-vercel') {
    blocked = {
      code: 'setup',
      message: 'This server does not run on Vercel, so it gets no identity token. On your computer, start the site with npm run site.',
    };
  } else if ((where === 'test') !== issuer.startsWith(TEST_ISSUER)) {
    blocked = { code: 'setup', message: 'The account trusts another token issuer than the one of this site. The site must be set up again.' };
  } else if (rules.paused) {
    blocked = { code: 'paused', message: 'The owner paused this account, so nothing can be paid.' };
  } else if (feeBalance < LOWEST_FEE_BALANCE) {
    blocked = {
      code: 'fees',
      message: `The fee key has only ${amount(feeBalance)} XLM left and must be refilled before anything can be sent. The account's money is untouched.`,
    };
  } else if (accountBalance < AMOUNT) {
    blocked = { code: 'funds', message: 'The account has no money left to give. The owner has to refill it.' };
  } else if (rules.spent_today + AMOUNT + RESERVE > rules.daily_cap) {
    blocked = {
      code: 'cap',
      message: "Today's payments are used up: the contract itself limits them. They start again at midnight UTC. The attacks below still work.",
    };
  }
  return {
    account,
    recipient,
    token,
    amount: amount(AMOUNT),
    accountBalance: amount(accountBalance),
    recipientBalance: amount(recipientBalance),
    dailyCap: amount(rules.daily_cap),
    paidToday: amount(rules.spent_today),
    reserve: amount(RESERVE),
    feeKey: feeKey.publicKey(),
    feeBalance: amount(feeBalance),
    issuer,
    blocked,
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
  const { blocked } = await patient('read the account', status);
  if (blocked && (paying || blocked.code !== 'cap')) throw new Trouble(blocked.code, blocked.message);
  return site();
}

/** A payment of the site, found on the ledger. */
export interface Payment {
  transaction: string;
  /** Ledger close time, UTC. */
  at: string;
}

/**
 * Payments made in about the last twelve hours, the latest first. They are read
 * from the ledger's events, as anyone can.
 */
export async function recentPayments({ network, account, token, recipient }: Site): Promise<Payment[]> {
  const topic = (value: xdr.ScVal) => value.toXdr('base64');
  const { sequence } = await network.server.getLatestLedger();
  const { events } = await network.server.getEvents({
    startLedger: Math.max(1, sequence - RECENT_LEDGERS),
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
