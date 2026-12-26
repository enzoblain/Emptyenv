/** The RPC server: which one, how to read an account from it, how it fails. */
import { Account, Keypair, Networks, rpc, xdr } from '@stellar/stellar-sdk';

const TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
/** An RPC server that accepts a request without answering must not stop us. */
const REQUEST_TIMEOUT_MS = 10_000;

export interface Connection {
  /**
   * Pays network fees and submits transactions. It has no right over the money
   * of an Emptyenv account, and must not be the payer itself.
   */
  feeKey: Keypair;
  /** Defaults to `STELLAR_RPC_URL`, then to the public testnet server. */
  rpcUrl?: string;
  /** Defaults to `STELLAR_NETWORK_PASSPHRASE`, then to testnet. */
  networkPassphrase?: string;
  /** Replaces the server built from `rpcUrl`. */
  server?: rpc.Server;
}

/** A {@link Connection} with its defaults applied. */
export interface Network {
  server: rpc.Server;
  passphrase: string;
}

/** Applies the environment variables and the defaults. Sends nothing. */
export function connect({ server, rpcUrl, networkPassphrase }: Connection): Network {
  return {
    server:
      server ??
      new rpc.Server(rpcUrl ?? (process.env.STELLAR_RPC_URL || TESTNET_RPC_URL), {
        timeout: REQUEST_TIMEOUT_MS,
      }),
    passphrase:
      networkPassphrase ?? (process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET),
  };
}

/**
 * Reads an account's sequence number. Unlike `server.getAccount`, it does not
 * present an outage as a missing account.
 *
 * @returns undefined if the account does not exist
 * @throws the network error, if the server does not answer
 */
export async function readAccount(server: rpc.Server, address: string): Promise<Account | undefined> {
  const accountId = Keypair.fromPublicKey(address).xdrPublicKey();
  const { entries } = await server.getLedgerEntries(
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
  );
  const value = entries[0]?.val;
  return value?.type === 'account' ? new Account(address, value.value.seqNum.toString()) : undefined;
}

/** No transaction can be built: its source account does not exist. */
export class MissingFeeAccount extends Error {
  override readonly message = 'the fee key has no account on this network; send it a few XLM';
}

/**
 * Describes a network error without its request, which can hold the token.
 */
export function describeFailure(error: unknown): string {
  const status = (error as { response?: { status?: unknown } } | undefined)?.response?.status;
  if (typeof status === 'number') return `the RPC server answered HTTP ${status}`;
  if (error instanceof MissingFeeAccount) return error.message;
  return 'the RPC server could not be reached';
}
