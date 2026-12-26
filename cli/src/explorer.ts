const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** Public page of a transaction. */
export function transactionLink(hash: string): string {
  return `${EXPLORER}/tx/${hash}`;
}

/** Public page of a contract, with its history. */
export function contractLink(contract: string): string {
  return `${EXPLORER}/contract/${contract}`;
}
