import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { AMOUNT, type Site } from './settings.ts';

/** About twelve hours. RPC servers read at most 10,000 ledgers for one request. */
const HALF_DAY_LEDGERS = 8_640;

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
