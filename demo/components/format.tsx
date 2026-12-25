export const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** A link that opens the explorer in a new tab, and says so. */
export function ExplorerLink({ path, label, about }: { path: string; label: string; about?: string }) {
  return (
    <a href={`${EXPLORER}/${path}`} target="_blank" rel="noopener noreferrer">
      {label}
      <span className="unseen">
        {about ? `: ${about}` : ''} (opens in a new tab)
      </span>
    </a>
  );
}

/** The same text on the server and in every browser. */
export function utc(at: string): string {
  return `${at.slice(0, 10)}, ${at.slice(11, 16)} UTC`;
}

/** `refused, 8 Replayed` or `accepted`, with a capital. */
export function sentence(result: string): string {
  return result.charAt(0).toUpperCase() + result.slice(1);
}
