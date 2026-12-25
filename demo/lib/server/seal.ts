import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Trouble } from './problem.ts';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Encrypts text that the visitor's browser keeps for the server, so that it can
 * neither be read nor changed. Any instance of the function can open it.
 *
 * @param secret - of the server; the encryption key is derived from it
 */
export function seal(text: string, secret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

/** @throws {Trouble} if the text was not sealed by this server */
export function open(sealed: string, secret: string): string {
  try {
    const bytes = Buffer.from(sealed, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret), bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
    return decipher.update(bytes.subarray(IV_BYTES, -TAG_BYTES), undefined, 'utf8') + decipher.final('utf8');
  } catch {
    throw new Trouble('unclear', 'This payment can no longer be followed from here. Look for it on the account page.');
  }
}

function keyFrom(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, '', 'emptyenv demo: pending payment', 32));
}
