# SDK and account command

How to pay from an Emptyenv account and how to create and manage one. The rules, proofs and error codes behind them: [contract interface](api.md). Real runs: [testnet](testnet.md).

**Nothing here has run on Vercel yet.** Every payment so far used a token from the [local test issuer](#local-test-issuer). The Vercel token source is written from Vercel's documentation and package, and waits for roadmap task T1b.

"No key" means no key to the money. The server still holds a small fee key that submits transactions and pays network fees; it has no right over the account.

## Pay

```ts
import { Keypair } from '@stellar/stellar-sdk';
import { pay, vercelSigner } from 'emptyenv';

// Before: const payer = Keypair.fromSecret(process.env.PAYER_SECRET_KEY!);
const payer = vercelSigner({ account: process.env.EMPTYENV_ACCOUNT_ID! });

const feeKey = Keypair.fromSecret(process.env.FEE_PAYER_SECRET_KEY!);
const { hash } = await pay({ from: payer, feeKey, token, to, amount: 10_000_000n });
```

`pay` takes a plain `Keypair` or a `vercelSigner`, so only the line that creates the payer changes. Full function: [`sdk/examples/payout.ts`](../sdk/examples/payout.ts).

With your own transaction code, pass `vercelSigner(...)` to stellar-sdk's `authorizeEntry` in place of the `Keypair`: it is a `SigningCallback`. Then simulate again with the signed entry before sending, as the [interface](api.md#pay) explains.

The package is not on npm. It is used from this repository's workspace.

## Never pay twice

An authorization works once. `pay` retries temporary failures by itself, always with the same authorization. **After an error, do not call `pay` again blindly.** Read `error.retry`:

| `error.retry` | Meaning | Do |
|---|---|---|
| `new` | no usable authorization is left | a new `pay` is safe |
| `same` | the authorization may still be used, even by someone who saw it | `error.call.submit()`, or `error.call.settle()`, which waits until the payment was made or never will be |

A function can also be stopped after it sent the payment. To survive that, save the authorization first:

```ts
const call = await preparePayment({ from: payer, feeKey, token, to, amount });
await store.set(orderId, call.save()); // contains the token: keep it private
await call.submit();

// In a later run, for the same order:
await AuthorizedCall.restore(saved, { feeKey }).submit(); // pays only if it was not paid
```

Restore it before its token expires; the account forgets used authorizations after that.

`call.simulate()` asks the network whether the call would pass, and sends nothing.

Several functions can share one fee key: a transaction that loses the race for its sequence number is built again with the same authorization.

## Errors

Every failure is an `EmptyenvError`. It never contains a token, and neither does a logged `AuthorizedCall`. The original network and token errors are dropped on purpose, because they can hold one.

| `kind` | Meaning |
|---|---|
| `refused` | the account said no; `refusal.code` and `refusal.name` are those of the [interface](api.md#errors), and `message` explains them |
| `token` | no usable identity token |
| `failed` | another reason, such as a balance that is too low |
| `expired` | the authorization ran out unused |
| `uncertain` | the network could not say what happened |

A refusal is normally found by the simulation: nothing is sent, and `hash` is undefined.

## Where the proof comes from

| Piece | File | To change it |
|---|---|---|
| Token source | [`token-source.ts`](../sdk/src/token-source.ts) | implement `TokenSource`, one function from an audience to a token |
| Proof | [`proof.ts`](../sdk/src/proof.ts) | implement `Prover`, one function from a call hash to the entry's `signature`, and use it in `vercelSigner` |

Switching to a signature by Vercel KMS means another `Prover`. The call hash, retries and errors stay as they are.

### Local test issuer

`emptyenv/testing` signs tokens with a local key, for accounts created with `--test-issuer`.

```ts
import { createTestIssuer } from 'emptyenv/testing';

const issuer = createTestIssuer({ projectId: 'prj_test', key: process.env.EMPTYENV_TEST_ISSUER_KEY });
const payer = vercelSigner({ account, tokenSource: issuer.tokenSource() });
const fromPreview = issuer.tokenSource({ environment: 'preview' }); // refused by the account
```

It is never a default, no environment variable enables it, it refuses to start on a production deployment, and it prints `TEST ISSUER` each time it is created or signs.

## Create and manage an account

Run `npm run emptyenv -- <command>` at the root of the repository, after `npm ci`. `--help` lists every option.

```bash
npm run emptyenv -- create --project prj_... --team my-team --cap 5 --recipient G...
```

1. It downloads the keys published for the team by Vercel.
2. It creates the owner's passkey on a page served on `localhost`.
3. It deploys the account from the [contract code on testnet](testnet.md), or from `--wasm <file>`, and reads every setting back.
4. It asks the passkey to approve a call that is only simulated: this proves that the owner can act **before** you send money.

| Command | Who approves |
|---|---|
| `status`, `fund` | nobody; `fund` sends the fee key's own tokens |
| `pause`, `resume`, `set-cap`, `allow`, `disallow`, `add-keys`, `remove-key`, `withdraw` | the owner |

- **Check the team and project.** They cannot be changed later, and Vercel's server publishes keys for any team name, so a typing error is not detected.
- **Tokens:** `native` (test XLM), `CODE:ISSUER` or a contract address. The token contract must exist, and recipients need a trustline for an issued asset.
- **When Vercel publishes a new key,** run `add-keys`. The account trusts it after the delay chosen at creation, 24 hours by default.
- **Testnet only.** Other networks are refused.

### Keys

Keys are read from the environment and are never options. The command does not read `.env`. Missing testnet keys are generated in `.emptyenv/secrets.env`, readable by you alone and ignored by git; later commands load them.

### The owner

The passkey belongs to `localhost`. It works from any computer where it is synced, with this command. Other pages served on `localhost` can ask to use it, but never without your approval: only approve on the page this command opened.

`--owner test` uses a software key instead, so that tests need nobody. Whoever reads that key controls the account. It prints `TEST OWNER` each time it is used.

## Test

| Command | What it runs |
|---|---|
| `npm test` | unit tests of both packages, with a simulated network; the passkey page in Chrome with a virtual device, if Chrome is found or `CHROME_PATH` is set |
| `npm run testnet` | the [whole scenario on testnet](testnet.md#sdk-and-command), with throwaway keys; not in CI |
