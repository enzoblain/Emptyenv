/** Encodes values as the contracts expect them. */
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { SigningKey } from './issuer.ts';

export const address = (value: string) => new Address(value).toScVal();
export const bool = (value: boolean) => xdr.ScVal.scvBool(value);
export const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(value);
export const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
export const text = (value: string) => nativeToScVal(value, { type: 'string' });
export const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' });
export const vec = (values: xdr.ScVal[]) => xdr.ScVal.scvVec(values);

/** The host refuses a struct whose names are not in alphabetical order. */
export const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name]! })),
  );

export const signingKey = ({ kid, modulus }: SigningKey) => struct({ kid: text(kid), modulus: bytes(modulus) });
