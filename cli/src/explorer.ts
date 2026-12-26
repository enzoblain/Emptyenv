/**
 * Public pages of testnet. The demo site also loads this file in the browser:
 * it must import nothing.
 */

/** Address that every page starts with. */
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** Public page of a transaction. */
export function transactionLink(hash: string): string {
  return `${EXPLORER}/tx/${hash}`;
}

/** Public page of a contract, with its history. */
export function contractLink(contract: string): string {
  return `${EXPLORER}/contract/${contract}`;
}
