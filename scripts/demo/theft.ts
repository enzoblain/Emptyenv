/** The thief who reads every environment variable of the server, and what he can do with them. */
import { Address, xdr } from '@stellar/stellar-sdk';
import { accountSigner } from 'emptyenv';
import { createTestIssuer } from 'emptyenv/testing';
import { TestOwner } from '../../cli/src/test-keys.ts';
import { authorizeTwice, NOT_AUTHORIZED, refusal, sendUnchecked, transferArgs } from '../../cli/shared/ledger.ts';
import { noToken, signedBy } from '../../cli/shared/proofs.ts';
import { approvedBy, rewritten, signingKey } from './proofs.ts';
import { PROJECT, type Scene, XLM } from './scene.ts';

/** Shows what the thief finds, then tries what these values could be used for. */
export async function robServer(scene: Scene): Promise<void> {
  showEnvironment(scene);
  await payWithoutToken(scene);
  await signWithOtherKeys(scene);
  await forgeTokens(scene);
}

function showEnvironment(scene: Scene): void {
  const { stage } = scene;
  scene.report.step('"I am the thief": I read every environment variable of the server');
  scene.say('These values were made for this run and are worthless: here they are in full.\n');
  showVariable(scene, 'FEE_PAYER_SECRET_KEY', stage.feeKey.secret(), {
    can: "take or waste this key's whole own balance, about 10,000 test XLM here. Payments then stop until the server gets a new one",
    cannot: "move the account's money or change its rules",
  });
  showVariable(scene, 'EMPTYENV_ACCOUNT_ID', stage.account, {
    can: 'be looked up by anyone: it is a public address',
    cannot: 'authorize anything',
  });
  showVariable(
    scene,
    'STELLAR_RPC_URL',
    // A private server's address can hold an access key.
    process.env.STELLAR_RPC_URL ? '(set on this computer, not shown)' : '(empty: the public testnet server)',
    { can: 'read the ledger and submit transactions', cannot: 'sign anything' },
  );
  showVariable(scene, 'STELLAR_NETWORK_PASSPHRASE', '(empty: testnet)', {
    can: 'name the network, which is public',
    cannot: 'sign anything',
  });
  scene.say('Not a variable: the identity token that Vercel gives to a running function. It is never shown.');
  scene.say('  A thief who steals it from a production function could, while it is valid, ask for payment');
  scene.say('  tokens and pay: only the allowed recipient, and only up to the daily cap.');
  scene.say("The test issuer and the test owner play Vercel and the owner's passkey. Their keys exist in");
  scene.say('  this process only; an application never has them.\n');
}

function showVariable(
  scene: Scene,
  name: string,
  value: string,
  { can, cannot }: { can: string; cannot: string },
): void {
  scene.say(`${name}=${value}`);
  scene.say(`  can     ${can}`);
  scene.say(`  cannot  ${cannot}\n`);
}

/** What a server without Vercel can send. */
async function payWithoutToken(scene: Scene): Promise<void> {
  const { stage, shop, production } = scene;
  const without = await scene.patient('prepare a payment without a token', () =>
    authorizeTwice(stage, shop, XLM, scene.withToken(production), accountSigner(stage.account, noToken)),
  );
  scene.sent(
    'The thief pays without a token',
    refusal(10),
    await scene.patient('send a payment without a token', sendUnchecked(stage, without.bad, without.resources)),
  );
}

/** A stolen key, or a key of the thief, in place of the owner's passkey. */
async function signWithOtherKeys(scene: Scene): Promise<void> {
  const { stage, owner } = scene;
  const { account, feeKey } = stage;
  const byFeeKey = accountSigner(account, signedBy(feeKey));
  const thief = feeKey.publicKey();
  const addThief = {
    contract: account,
    functionName: 'set_recipient',
    args: [new Address(thief).toScVal(), xdr.ScVal.scvBool(true)],
  };
  await scene.tried('The fee key signs a payment to the thief: not a kind of proof the account reads', `refused, ${NOT_AUTHORIZED}`, {
    from: byFeeKey,
    args: transferArgs(stage, thief, XLM),
  });
  await scene.tried('The fee key signs a change of the rules: not a kind of proof either', `refused, ${NOT_AUTHORIZED}`, {
    from: byFeeKey,
    ...addThief,
  });
  // The same well-formed approval twice: only the key that signs it differs.
  await scene.tried("The thief forges the owner's approval with his own P-256 key", `refused, ${NOT_AUTHORIZED}`, {
    from: accountSigner(account, approvedBy(new TestOwner(undefined, () => {}))),
    ...addThief,
  });
  await scene.tried('For comparison, the same approval signed by the real owner', 'accepted', {
    from: accountSigner(account, approvedBy(owner)),
    ...addThief,
  });
}

/** Tokens that Vercel did not sign, or not for this payment. */
async function forgeTokens(scene: Scene): Promise<void> {
  const { issuer, production } = scene;
  const own = createTestIssuer({ projectId: PROJECT, announce: () => {} });
  await scene.tried('The thief signs a perfect token with his own key', refusal(14), {
    from: scene.withToken(rewritten(production, signingKey(own), (claims) => claims)),
  });
  await scene.tried("The thief uses the function's ordinary token, not made for a payment", refusal(16), {
    from: scene.withToken(issuer.tokenSource({ aud: 'https://vercel.com/test-team' })),
  });
}
