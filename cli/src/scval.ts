/** Encodes values as the contracts expect them. */
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { SigningKey } from './issuer.ts';

/** An account (`G...`) or a contract (`C...`). */
export const address = (value: string) => new Address(value).toScVal();

/** A yes or no, such as whether payments are paused. */
export const bool = (value: boolean) => xdr.ScVal.scvBool(value);

/** Raw bytes; the contract checks their length. */
export const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(value);

/** An amount of a token, in its smallest unit. */
export const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });

/** A `String` of the contract, not a `Symbol`. */
export const text = (value: string) => nativeToScVal(value, { type: 'string' });

/** A number of seconds. */
export const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' });

/** A list of encoded values. */
export const vec = (values: xdr.ScVal[]) => xdr.ScVal.scvVec(values);

/** The host refuses a struct whose names are not in alphabetical order. */
export const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name]! })),
  );

/** An issuer key, as `add_key` and the constructor take it. */
export const signingKey = ({ kid, modulus }: SigningKey) => struct({ kid: text(kid), modulus: bytes(modulus) });
