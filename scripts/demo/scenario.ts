import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address, Asset, Keypair, xdr } from '@stellar/stellar-sdk';
import { accountSigner, preparePayment, type TokenSource, vercelSigner } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import { CONTRACT_CODE, deployAccount } from '../../cli/src/deployment.ts';
import { readKeySet } from '../../cli/src/issuer.ts';
import { ensureFunded, read, testnet } from '../../cli/src/network.ts';
import { ownerActions, prepareOwnerAction } from '../../cli/src/owner-action.ts';
import { Store } from '../../cli/src/store.ts';
import { TestOwner } from '../../cli/src/test-keys.ts';
import { fundAccount } from '../../cli/src/transfer.ts';
import {
  authorizeTwice,
  copyFromLedger,
  isCodeInstalled,
  NOT_AUTHORIZED,
  type Outcome,
  patiently,
  refusal,
  sendUnchecked,
  sha256,
  simulate,
  type Stage,
  submitOnce,
  transferArgs,
} from './ledger.ts';
import { approvedBy, badlyPadded, noToken, rewritten, signedBy, signingKey, tokenIn } from './proofs.ts';
import { type Print, Report } from './report.ts';

const PROJECT = 'prj_emptyenv_demo';
const XLM = 10_000_000n;
const FUNDS = 10n * XLM;
const DAILY_CAP = 5n * XLM;
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const SIMULATED = 'simulation: testnet ran the contract, nothing was sent';
const WASM = new URL('../../contracts/emptyenv_account.wasm', import.meta.url);

const NOTICE = [
  'TEST TOKENS: the identity tokens in this demo are signed by a local test issuer, not by Vercel.',
  '- This proves what the contract accepts and refuses, on the real Stellar testnet.',
  "- It does not show how Vercel's own tokens behave: docs/token-spike.md gives the current state.",
];

/**
 * Runs the whole demo on testnet with keys made for this run only.
 *
 * @param print - receives every line; no line ever holds a token
 * @returns whether every result was the expected one
 * @throws {NoAnswer} if testnet stays silent, with the step that failed
 */
export async function demo(print: Print): Promise<boolean> {
  const folder = mkdtempSync(join(tmpdir(), 'emptyenv-demo-'));
  try {
    return await play(new Report(print), print, new Store(folder));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function play(report: Report, print: Print, store: Store): Promise<boolean> {
  const say = (line: string) => report.say(line);
  const patient = <T>(what: string, work: () => Promise<T>) => patiently(what, work, say);
  for (const line of NOTICE) print(line);

  report.step('A new account on testnet, with throwaway keys');
  const network = testnet();
  // The notice above and below replaces the issuer's own announcements.
  const issuer = createTestIssuer({ projectId: PROJECT, announce: () => {} });
  const issuerKey = signingKey(issuer);
  const owner = new TestOwner();
  const feeKey = Keypair.random();
  const shop = Keypair.random().publicKey();
  const token = Asset.native().contractId(network.networkPassphrase);
  await Promise.all([
    patient('fund the fee key with friendbot', () => ensureFunded(network, feeKey.publicKey())),
    patient('fund the recipient with friendbot', () => ensureFunded(network, shop)),
  ]);
  say('Fee key and recipient: funded with test XLM by friendbot');

  const installed = await patient('look for the contract code', () => isCodeInstalled(network));
  const { account, hash: deployment } = await patient('deploy the account', () =>
    deployAccount(
      network,
      feeKey,
      {
        owner: owner.publicKey,
        token,
        dailyCap: DAILY_CAP,
        recipients: [shop],
        issuer: issuer.issuer,
        projectId: PROJECT,
        keys: readKeySet(issuer.keySet()),
        keyDelay: 86_400n,
      },
      // Testnet is reset now and then, which removes the installed code.
      installed ? undefined : readFileSync(WASM),
    ),
  );
  const stage: Stage = { network, feeKey, account, token };
  say(`Account:  ${EXPLORER}/contract/${account}`);
  await patient('put 10 XLM in the account', () => fundAccount(network, store, feeKey, account, token, FUNDS));
  say('Rules:    5 XLM per day at most, to one recipient. The account holds 10 XLM.\n');

  const code = await patient('download the code of the account', () =>
    network.server.getContractWasmByContractId(account),
  );
  report.case({
    title: 'The account runs the code built from soroban/',
    expected: `SHA-256 ${CONTRACT_CODE}`,
    actual: `SHA-256 ${sha256(code)}`,
    because: 'Computed from the code downloaded from testnet. CI builds the same',
    evidence: link(deployment),
  });

  /** Reports a transaction that was really sent. */
  const sent = (title: string, expected: string, { result, because, hash }: Outcome) =>
    report.case({
      title,
      expected,
      actual: result,
      because,
      evidence: hash ? `${result === 'accepted' ? '' : 'failed transaction '}${link(hash)}` : 'none',
    });
  /** Tries a call that is only simulated. */
  const tried = async (
    title: string,
    expected: string,
    { from, contract = token, functionName = 'transfer', args = transferArgs(stage, shop, XLM) }: {
      from: ReturnType<typeof accountSigner>;
      contract?: string;
      functionName?: string;
      args?: xdr.ScVal[];
    },
  ) => {
    const { result, because } = await patient(`simulate: ${title}`, () =>
      simulate(stage, from, contract, functionName, args),
    );
    report.case({ title, expected, actual: result, because, evidence: SIMULATED });
  };
  const withToken = (tokenSource: TokenSource) => vercelSigner({ account, tokenSource });
  const production = issuer.tokenSource();

  report.step('A payment succeeds');
  const paid = await patient(
    'pay 1 XLM',
    // `pay` in two steps, to keep the authorization if testnet fails midway.
    submitOnce(() => preparePayment({ ...network, feeKey, from: withToken(production), token, to: shop, amount: XLM })),
  );
  sent('The server pays 1 XLM with vercelSigner', 'accepted', paid);
  // Everything below attacks this payment.
  if (!paid.hash || paid.result !== 'accepted') return finish(report, print);

  report.step('"I am the thief": I read every environment variable of the server');
  say('These values were made for this run and are worthless: here they are in full.\n');
  variable(say, 'FEE_PAYER_SECRET_KEY', feeKey.secret(), {
    can: "take or waste this key's whole own balance, about 10,000 test XLM here. Payments then stop until the server gets a new one",
    cannot: "move the account's money or change its rules",
  });
  variable(say, 'EMPTYENV_ACCOUNT_ID', account, {
    can: 'be looked up by anyone: it is a public address',
    cannot: 'authorize anything',
  });
  variable(
    say,
    'STELLAR_RPC_URL',
    // A private server's address can hold an access key.
    process.env.STELLAR_RPC_URL ? '(set on this computer, not shown)' : '(empty: the public testnet server)',
    { can: 'read the ledger and submit transactions', cannot: 'sign anything' },
  );
  variable(say, 'STELLAR_NETWORK_PASSPHRASE', '(empty: testnet)', {
    can: 'name the network, which is public',
    cannot: 'sign anything',
  });
  say('Not a variable: the identity token that Vercel gives to a running function. It is never shown.');
  say('  A thief who steals it from a production function could, while it is valid, ask for payment');
  say('  tokens and pay: only the allowed recipient, and only up to the daily cap.');
  say("The test issuer and the test owner play Vercel and the owner's passkey. Their keys exist in");
  say('  this process only; an application never has them.\n');

  const without = await patient('prepare a payment without a token', () =>
    authorizeTwice(stage, shop, XLM, withToken(production), accountSigner(account, noToken)),
  );
  sent(
    'The thief pays without a token',
    refusal(10),
    await patient('send a payment without a token', sendUnchecked(stage, without.bad, without.resources)),
  );
  const byFeeKey = accountSigner(account, signedBy(feeKey));
  const thief = feeKey.publicKey();
  const addThief = {
    contract: account,
    functionName: 'set_recipient',
    args: [new Address(thief).toScVal(), xdr.ScVal.scvBool(true)],
  };
  await tried('The fee key signs a payment to the thief: not a kind of proof the account reads', `refused, ${NOT_AUTHORIZED}`, {
    from: byFeeKey,
    args: transferArgs(stage, thief, XLM),
  });
  await tried('The fee key signs a change of the rules: not a kind of proof either', `refused, ${NOT_AUTHORIZED}`, {
    from: byFeeKey,
    ...addThief,
  });
  // The same well-formed approval twice: only the key that signs it differs.
  await tried("The thief forges the owner's approval with his own P-256 key", `refused, ${NOT_AUTHORIZED}`, {
    from: accountSigner(account, approvedBy(new TestOwner(undefined, () => {}))),
    ...addThief,
  });
  await tried('For comparison, the same approval signed by the real owner', 'accepted', {
    from: accountSigner(account, approvedBy(owner)),
    ...addThief,
  });
  const own = createTestIssuer({ projectId: PROJECT, announce: () => {} });
  await tried('The thief signs a perfect token with his own key', refusal(14), {
    from: withToken(rewritten(production, signingKey(own), (claims) => claims)),
  });
  await tried("The thief uses the function's ordinary token, not made for a payment", refusal(16), {
    from: withToken(issuer.tokenSource({ aud: 'https://vercel.com/test-team' })),
  });

  report.step('Replay of an old token');
  say('The token of the first payment is public: the thief copies it from the ledger.\n');
  const old = await patient('read the first payment', () => copyFromLedger(network, paid.hash!));
  sent(
    'The same authorization, sent again',
    refusal(8),
    await patient('send the old authorization', sendUnchecked(stage, old.operation, old.resources)),
  );
  await tried('The old token on another payment, of 2 XLM', refusal(16), {
    from: withToken({ getToken: async () => tokenIn(old.entry) }),
    args: transferArgs(stage, shop, 2n * XLM),
  });

  report.step("The same call with a preview's token");
  say('One payment gets two tokens. They differ by one claim, the environment.\n');
  const twins = await patient('prepare the same call twice', () =>
    authorizeTwice(stage, shop, XLM, withToken(production), withToken(issuer.tokenSource({ environment: 'preview' }))),
  );
  sent(
    "With a preview's token",
    refusal(18),
    await patient("send the call with a preview's token", sendUnchecked(stage, twins.bad, twins.resources)),
  );
  sent(
    'The very same call, with a production token',
    'accepted',
    await patient('send the call with a production token', sendUnchecked(stage, twins.good, twins.resources)),
  );

  report.step('Everything else the account refuses');
  const changed = (change: (claims: string) => string) => withToken(rewritten(production, issuerKey, change));
  await tried('Token of another project', refusal(17), {
    from: withToken(issuer.tokenSource({ project_id: 'prj_other' })),
  });
  await tried('Token issued for another call', refusal(16), {
    from: withToken(issuer.tokenSource({ aud: '00'.repeat(32) })),
  });
  await tried('Token that expired a minute ago', refusal(19), {
    from: withToken(issuer.tokenSource({ exp: Math.floor(Date.now() / 1000) - 60 })),
  });
  // More than a whole day's cap: right even if midnight UTC passes during the run.
  await tried('6 XLM, over the daily cap of 5', refusal(7), {
    from: withToken(production),
    args: transferArgs(stage, shop, DAILY_CAP + XLM),
  });
  await tried('Recipient that is not allowed', refusal(6), {
    from: withToken(production),
    args: transferArgs(stage, thief, XLM),
  });
  await tried('Malformed claim: the expiry is text', refusal(10), {
    from: changed((claims) => claims.replace(/"exp":(\d+)/, '"exp":"$1"')),
  });
  await tried('Duplicate claim: preview, then production', refusal(10), {
    from: changed((claims) => claims.replace('{', '{"environment":"preview",')),
  });
  await tried('Signature with bad padding', refusal(14), {
    from: withToken(badlyPadded(production, issuerKey)),
  });

  report.step('The owner pauses the account');
  const pause = await patient(
    'pause the account',
    submitOnce(() =>
      prepareOwnerAction({ network, feeKey, account, owner, action: ownerActions.setPaused(true), decimals: 7 }),
    ),
  );
  sent('The owner uses the kill switch', 'accepted', pause);
  await tried('A correct payment while paused', refusal(1), { from: withToken(production) });

  report.step('Where the money is');
  const balance = (address: string) =>
    patient('read a balance', () => read(network, token, 'balance', [new Address(address).toScVal()])) as Promise<bigint>;
  const left = await balance(account);
  report.case({
    title: 'Only the two accepted payments left the account',
    expected: `${(FUNDS - 2n * XLM) / XLM} XLM left of ${FUNDS / XLM}`,
    actual: `${Number(left) / Number(XLM)} XLM left of ${FUNDS / XLM}`,
    evidence: `${EXPLORER}/contract/${account}`,
  });
  return finish(report, print);
}

function finish(report: Report, print: Print): boolean {
  report.summary();
  print('');
  for (const line of NOTICE) print(line);
  return report.allAsExpected;
}

function variable(
  say: (line: string) => void,
  name: string,
  value: string,
  { can, cannot }: { can: string; cannot: string },
): void {
  say(`${name}=${value}`);
  say(`  can     ${can}`);
  say(`  cannot  ${cannot}\n`);
}

function link(hash: string): string {
  return `${EXPLORER}/tx/${hash}`;
}
