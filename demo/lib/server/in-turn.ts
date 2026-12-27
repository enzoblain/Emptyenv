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
