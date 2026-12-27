/** Payments that the account refuses because of their token, their amount or their recipient. */
import { authorizeTwice, copyFromLedger, refusal, sendUnchecked, transferArgs } from '../../cli/shared/ledger.ts';
import { tokenIn } from '../../cli/shared/proofs.ts';
import { badlyPadded, rewritten, signingKey } from './proofs.ts';
import { DAILY_CAP, type Scene, XLM } from './scene.ts';

/**
 * Sends the first payment again, then uses its token for another one.
 *
 * @param paid - transaction of the first payment
 */
export async function replay(scene: Scene, paid: string): Promise<void> {
  const { stage, shop } = scene;
  scene.report.step('Replay of an old token');
  scene.say('The token of the first payment is public: the thief copies it from the ledger.\n');
  const old = await scene.patient('read the first payment', () => copyFromLedger(stage.network, paid));
  scene.sent(
    'The same authorization, sent again',
    refusal(8),
    await scene.patient('send the old authorization', sendUnchecked(stage, old.operation, old.resources)),
  );
  await scene.tried('The old token on another payment, of 2 XLM', refusal(16), {
    from: scene.withToken({ getToken: async () => tokenIn(old.entry) }),
    args: transferArgs(stage, shop, 2n * XLM),
  });
}

/** Sends one payment twice: with a preview's token, then with production's. */
export async function usePreviewToken(scene: Scene): Promise<void> {
  const { stage, shop, issuer, production } = scene;
  scene.report.step("The same call with a preview's token");
  scene.say('One payment gets two tokens. They differ by one claim, the environment.\n');
  const twins = await scene.patient('prepare the same call twice', () =>
    authorizeTwice(stage, shop, XLM, scene.withToken(production), scene.withToken(issuer.tokenSource({ environment: 'preview' }))),
  );
  scene.sent(
    "With a preview's token",
    refusal(18),
    await scene.patient("send the call with a preview's token", sendUnchecked(stage, twins.bad, twins.resources)),
  );
  scene.sent(
    'The very same call, with a production token',
    'accepted',
    await scene.patient('send the call with a production token', sendUnchecked(stage, twins.good, twins.resources)),
  );
}

/** Tries each other token or payment that the contract has a reason to refuse. Nothing is sent. */
export async function tryOtherRefusals(scene: Scene): Promise<void> {
  const { stage, shop, issuer, production } = scene;
  const issuerKey = signingKey(issuer);
  scene.report.step('Everything else the account refuses');
  const changed = (change: (claims: string) => string) => scene.withToken(rewritten(production, issuerKey, change));
  await scene.tried('Token of another project', refusal(17), {
    from: scene.withToken(issuer.tokenSource({ project_id: 'prj_other' })),
  });
  await scene.tried('Token issued for another call', refusal(16), {
    from: scene.withToken(issuer.tokenSource({ aud: '00'.repeat(32) })),
  });
  await scene.tried('Token that expired a minute ago', refusal(19), {
    from: scene.withToken(issuer.tokenSource({ exp: Math.floor(Date.now() / 1000) - 60 })),
  });
  // More than a whole day's cap: right even if midnight UTC passes during the run.
  await scene.tried('6 XLM, over the daily cap of 5', refusal(7), {
    from: scene.withToken(production),
    args: transferArgs(stage, shop, DAILY_CAP + XLM),
  });
  await scene.tried('Recipient that is not allowed', refusal(6), {
    from: scene.withToken(production),
    args: transferArgs(stage, stage.feeKey.publicKey(), XLM),
  });
  await scene.tried('Malformed claim: the expiry is text', refusal(10), {
    from: changed((claims) => claims.replace(/"exp":(\d+)/, '"exp":"$1"')),
  });
  await scene.tried('Duplicate claim: preview, then production', refusal(10), {
    from: changed((claims) => claims.replace('{', '{"environment":"preview",')),
  });
  await scene.tried('Signature with bad padding', refusal(14), {
    from: scene.withToken(badlyPadded(production, issuerKey)),
  });
}
