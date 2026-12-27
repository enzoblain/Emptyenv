/**
 * Writes bytes in lowercase hexadecimal, two digits each: how the network names
 * a transaction, and a token its call hash.
 */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
