/** The account contract, written again in TypeScript for the testnet in memory. */
import { createPublicKey, verify } from 'node:crypto';
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { toHex } from 'emptyenv';
import { readApproval, readSigned, rulesValue, signingKeyValue } from '../../cli/test/fake-contract.ts';
import { isApprovedBy } from '../../cli/src/owner.ts';

/** What the constructor received. */
interface Config {
  owner: Uint8Array;
  token: string;
  cap: bigint;
  recipients: string[];
  verifier: { issuer: string; project_id: string; keys: { kid: string; modulus: Uint8Array }[] };
}

/** The account said no. Without a code, the proof itself could not be read. */
export class Refusal extends Error {
  readonly code: number | undefined;
  constructor(code?: number) {
    super('refused');
    this.code = code;
  }
}

/**
 * One account. Its checks follow the contract's order, so that each case of the
 * demo must be refused for its own reason. Tests can break it on purpose.
 */
export class FakeAccount {
  /** Codes of the refusals that this broken account forgets. */
  forgets = new Set<number>();
  /** Never checks who signed an owner's approval. */
  acceptsAnyOwner = false;
  /** Issuer that the account says it trusts, instead of the one it checks. */
  statedIssuer: string | undefined;
  /** Daily cap, instead of the one that the account was created with. */
  cap: bigint | undefined;
  /** Empty until the account is created. */
  address = '';

  #created: Config | undefined;
  #paused = false;
  #spent = 0n;
  /** Ledger keys that the authorizations accepted so far used up. */
  #used = new Set<string>();

  create(address: string, constructorArgs: readonly xdr.ScVal[]): void {
    const [owner, token, cap, recipients, verifier] = constructorArgs.map((arg) => scValToNative(arg));
    this.address = address;
    this.#created = { owner, token, cap, recipients, verifier };
  }

  hasUsed(key: string): boolean {
    return this.#used.has(key);
  }

  /** Answers a function that only reads, or undefined for any other. */
  read(name: string, [argument]: any[]): xdr.ScVal | undefined {
    const { owner, token, recipients, verifier } = this.#config;
    switch (name) {
      case 'rules':
        return rulesValue({ owner, token, dailyCap: this.#cap, paused: this.#paused, spentToday: this.#spent });
      case 'identity':
        return nativeToScVal([this.statedIssuer ?? verifier.issuer, verifier.project_id]);
      case 'is_recipient':
        return xdr.ScVal.scvBool(recipients.includes(argument));
      case 'signing_key':
        return signingKeyValue(verifier.keys.find(({ kid }) => kid === argument)?.modulus);
    }
    return undefined;
  }

  /**
   * The contract's `__check_auth`.
   *
   * @returns the ledger keys that this authorization uses up
   * @throws {Refusal} with the contract's reason
   */
  check(entry: xdr.SorobanAuthorizationEntry, name: string, [, to, amount]: any[]): string[] {
    const signed = readSigned(entry, this.address);
    if (!signed) throw new Error('unexpected credentials');
    const { kind, proof, wanted, nonceKey } = signed;
    if (kind === 'Owner') {
      const { assertion, forThisCall } = readApproval(signed);
      this.#refuse(30, !forThisCall);
      // The host stops on a wrong signature, without a code of the contract.
      if (!this.acceptsAnyOwner && !isApprovedBy(this.#config.owner, assertion)) throw new Refusal();
      return [nonceKey];
    }
    if (kind !== 'Server') throw new Refusal();
    this.#refuse(1, this.#paused);
    this.#refuse(3, name !== 'transfer');
    this.#refuse(6, !this.#config.recipients.includes(to));
    this.#refuse(7, this.#spent + amount > this.#cap);
    this.#checkToken(Buffer.from(proof).toString(), toHex(wanted));
    this.#refuse(8, this.#used.has(nonceKey));
    return [nonceKey, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Used'), xdr.ScVal.scvBytes(wanted)]).toXdr('base64')];
  }

  /** Records a call that the account authorized, and what it used up. */
  accept(name: string, args: any[], used: string[]): void {
    for (const key of used) this.#used.add(key);
    if (name === 'set_paused') this.#paused = args[0];
    if (name === 'transfer') this.#spent += args[2];
  }

  /** What the ledger tells of a refusal. */
  events({ code }: Refusal): xdr.DiagnosticEvent[] {
    if (code === undefined) return [];
    return [
      new xdr.DiagnosticEvent({
        inSuccessfulContractCall: false,
        event: new xdr.ContractEvent({
          ext: xdr.ExtensionPoint.v0(),
          contractId: null,
          type: xdr.ContractEventType.diagnostic,
          body: xdr.ContractEventBody.v0(
            new xdr.ContractEventV0({
              topics: [xdr.ScVal.scvSymbol('error')],
              data: xdr.ScVal.scvVec([
                xdr.ScVal.scvString('failed account authentication with error'),
                new Address(this.address).toScVal(),
                xdr.ScVal.scvError(xdr.ScError.sceContract(code)),
              ]),
            }),
          ),
        }),
      }),
    ];
  }

  #checkToken(token: string, audience: string): void {
    const { verifier } = this.#config;
    const [header, payload, signature] = token.split('.');
    if (!header || !payload || !signature) throw new Refusal(10);
    const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
    const trusted = verifier.keys.find((key) => key.kid === kid);
    if (!trusted) throw new Refusal(12);
    const key = createPublicKey({
      key: { kty: 'RSA', n: Buffer.from(trusted.modulus).toString('base64url'), e: 'AQAB' },
      format: 'jwk',
    });
    this.#refuse(14, !verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url')));
    const text = Buffer.from(payload, 'base64url').toString();
    const claims = JSON.parse(text);
    const repeated = text.split('"environment":').length > 2;
    this.#refuse(10, repeated || typeof claims.exp !== 'number');
    this.#refuse(17, claims.project_id !== verifier.project_id);
    this.#refuse(18, claims.environment !== 'production');
    this.#refuse(16, claims.aud !== audience);
    this.#refuse(19, claims.exp <= Date.now() / 1000);
  }

  #refuse(code: number, wrong: boolean): void {
    if (wrong && !this.forgets.has(code)) throw new Refusal(code);
  }

  get #config(): Config {
    if (!this.#created) throw new Error('the account does not exist');
    return this.#created;
  }

  get #cap(): bigint {
    return this.cap ?? this.#config.cap;
  }
}
