import { Address, Operation, SorobanDataBuilder, xdr } from '@stellar/stellar-sdk';
import { accountSigner, type AccountSigner, AuthorizedCall, vercelSigner } from 'emptyenv';
import {
  authorizeTwice,
  copyFromLedger,
  NOT_AUTHORIZED,
  type Outcome,
  refusal,
  sendUnchecked,
  simulate,
  transferArgs,
} from '../../../scripts/demo/ledger.ts';
import { noToken, signedBy, tokenIn } from '../../../scripts/demo/proofs.ts';
import { readRules } from '../../../cli/src/account.ts';
import { read } from '../../../cli/src/network.ts';
import type { Attack, AttackResult, Check } from '../types.ts';
import { identity } from './identity.ts';
import { Trouble } from './problem.ts';
import { AMOUNT, ATTACK_AMOUNT, forgetStatus, inTurn, patient, recentPayments, readySite, type Site } from './stage.ts';

/** The attacks a visitor can start. None takes anything from the request. */
export const attacks: Record<Attack, () => Promise<AttackResult>> = { steal, replay, preview };

/** What a thief can try with the variables, then with a stolen function token. */
async function steal(): Promise<AttackResult> {
  const { place, tokens } = await identity();
  if (place === 'preview') throw elsewhere();
  const where = await readySite({ paying: false });
  const { account, token, recipient, feeKey, network } = where;
  const withToken = vercelSigner({ account, tokenSource: tokens() });
  const byFeeKey = accountSigner(account, signedBy(feeKey));
  // An address that the thief controls, with the stolen key.
  const thief = feeKey.publicKey();
  const pay = (to: string, amount = ATTACK_AMOUNT) => transferArgs(where, to, amount);

  const [rules, balance] = await patient('read the account', () =>
    Promise.all([
      readRules(network, account),
      read(network, token, 'balance', [new Address(account).toScVal()]) as Promise<bigint>,
    ]),
  );
  const overCap = rules.daily_cap + ATTACK_AMOUNT;
  const checks = await Promise.all([
    refusedOnLedger(where, 'A payment without an identity token', refusal(10), withToken, accountSigner(account, noToken)),
    simulated(where, 'A payment to the thief, signed with the fee key', `refused, ${NOT_AUTHORIZED}`, byFeeKey, token, 'transfer', pay(thief)),
    simulated(where, 'The thief added to the approved addresses, signed with the fee key', `refused, ${NOT_AUTHORIZED}`, byFeeKey, account, 'set_recipient', [
      new Address(thief).toScVal(),
      xdr.ScVal.scvBool(true),
    ]),
    simulated(where, 'With a stolen function token too: a payment to the thief', refusal(6), withToken, token, 'transfer', pay(thief)),
    // With less money than that, the token contract would refuse, not the account.
    ...(balance >= overCap
      ? [simulated(where, 'With a stolen function token too: more than the daily cap', refusal(7), withToken, token, 'transfer', pay(recipient, overCap))]
      : []),
  ]);
  return { checks };
}

/** Uses again the token of a payment, which is public on the ledger. */
async function replay(): Promise<AttackResult> {
  if ((await identity()).place === 'preview') throw elsewhere();
  const where = await readySite({ paying: false });
  const { network, account, token, recipient } = where;
  const [last] = await patient('look for a payment to copy', () => recentPayments(where));
  if (!last) {
    throw new Trouble('nothing-to-replay', 'There is no payment from the last day to copy. Make one in step 1, then replay it.');
  }
  const old = await patient('copy the payment', () => copyFromLedger(network, last.transaction));
  const oldToken = tokenIn(old.entry);
  // The account checks the dates of a token first, and remembers its use until then.
  const again = refusal(expiryOf(oldToken) > Date.now() / 1000 ? 8 : 19);
  const copy = await send(where, old.operation, old.resources);
  // The account checks its cap before the token, and this copy costs a full payment.
  const capFirst =
    copy.result === refusal(7) &&
    (await patient('read the cap', async () => {
      const { spent_today, daily_cap } = await readRules(network, account);
      return spent_today + AMOUNT > daily_cap;
    }));
  const checks = [
    check('The same payment, sent again as it was', capFirst ? refusal(7) : again, copy),
    await simulated(
      where,
      'The old token on a new payment',
      refusal(16),
      vercelSigner({ account, tokenSource: { getToken: async () => oldToken } }),
      token,
      'transfer',
      transferArgs(where, recipient, ATTACK_AMOUNT),
    ),
  ];
  const note = capFirst
    ? "Today's cap has no room for another full payment, and the account checks it first. So the copy is refused for the cap: on another day, the reason is that it was already used, as in the recorded results. The second attempt is small enough to fit, and is refused for its token."
    : undefined;
  return { checks, attacked: last, note };
}

/** Asks for a small payment with the identity of a preview deployment. */
async function preview(): Promise<AttackResult> {
  const { place, tokens } = await identity();
  if (place === 'production') {
    throw new Trouble('wrong-place', 'A production deployment cannot get the token of a preview. See the recorded result.');
  }
  const where = await readySite({ paying: false });
  const { account } = where;
  // Only a preview deployment can speak of itself: elsewhere the test issuer writes the word.
  const title = `A small payment to the approved wallet, ${place === 'test' ? "with a preview's token" : 'asked by a preview deployment'}`;
  if (place === 'preview') {
    const from = vercelSigner({ account, tokenSource: tokens() });
    return { checks: [check(title, refusal(18), await sendFromPreview(where, from))] };
  }
  const production = vercelSigner({ account, tokenSource: tokens() });
  const checks = [
    await refusedOnLedger(where, title, refusal(18), production, vercelSigner({ account, tokenSource: tokens({ environment: 'preview' }) })),
    await simulated(where, 'The same payment, with a production token', 'accepted', production, where.token, 'transfer', transferArgs(where, where.recipient, ATTACK_AMOUNT)),
  ];
  return { checks };
}

/**
 * Sends a payment that only has a preview's token. No accepted twin can tell
 * which resources to declare, so they are those of the latest payment, with the
 * nonce of this one.
 */
async function sendFromPreview(where: Site, from: AccountSigner): Promise<Outcome> {
  const { network, feeKey, token, recipient } = where;
  const [last] = await patient('look for a payment', () => recentPayments(where));
  if (!last) {
    throw new Trouble('nothing-to-replay', 'Make a payment on the production site first: this call copies its resources.');
  }
  const old = await patient('read the payment', () => copyFromLedger(network, last.transaction));
  const args = transferArgs(where, recipient, ATTACK_AMOUNT);
  const { entry } = JSON.parse(
    await patient('authorize the call', async () =>
      (await AuthorizedCall.create({ ...network, feeKey, from, contract: token, functionName: 'transfer', args })).save(),
    ),
  ) as { entry: string };
  const auth = xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64');
  const operation = Operation.invokeContractFunction({ contract: token, function: 'transfer', args, auth: [auth] });
  return send(where, operation, withNonce(old.resources, nonceOf(auth)));
}

/** The same resources, for an authorization with another nonce. */
function withNonce(resources: xdr.SorobanTransactionData, nonce: bigint): xdr.SorobanTransactionData {
  const data = new SorobanDataBuilder(resources.toXdr('base64'));
  const keys = data.getReadWrite().map((key) =>
    key.type === 'contractData' && key.value.key.type === 'scvLedgerKeyNonce'
      ? xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: key.value.contract,
            key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })),
            durability: key.value.durability,
          }),
        )
      : key,
  );
  return data.setReadWrite(keys).build();
}

function nonceOf({ credentials }: xdr.SorobanAuthorizationEntry): bigint {
  if (credentials.type === 'sorobanCredentialsAddress' || credentials.type === 'sorobanCredentialsAddressV2') return credentials.value.nonce;
  throw new TypeError('the entry has no address credentials');
}

/** When a token of the ledger expires, in Unix seconds. */
function expiryOf(token: string): number {
  return Number((JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { exp: unknown }).exp);
}

/** Sends a small payment with a bad proof, as a real transaction. */
async function refusedOnLedger(where: Site, title: string, expected: string, good: AccountSigner, bad: AccountSigner): Promise<Check> {
  const twins = await patient(title, async () => {
    try {
      return await authorizeTwice(where, where.recipient, ATTACK_AMOUNT, good, bad);
    } catch (error) {
      // The account may have changed since it was read: then say so, and stop.
      forgetStatus();
      await readySite({ paying: false });
      throw error;
    }
  });
  return check(title, expected, await send(where, twins.bad, twins.resources));
}

/** Sends a call that must be refused, and waits for its result. */
function send(where: Site, operation: xdr.Operation, resources: xdr.SorobanTransactionData): Promise<Outcome> {
  return inTurn(() => patient('send the call', sendUnchecked(where, operation, resources)));
}

async function simulated(
  where: Site,
  title: string,
  expected: string,
  ...[from, contract, functionName, args]: [AccountSigner, string, string, xdr.ScVal[]]
): Promise<Check> {
  return check(title, expected, await patient(title, () => simulate(where, from, contract, functionName, args)));
}

function check(title: string, expected: string, { result, because, hash }: Outcome): Check {
  return { title, expected, actual: result, because, evidence: hash ? { transaction: hash } : 'simulation' };
}

function elsewhere(): Trouble {
  return new Trouble('wrong-place', 'This is a preview deployment: the account refuses every payment from here. Use the production site.');
}
