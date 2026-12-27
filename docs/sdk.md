# SDK and account command

How to pay from an Emptyenv account and how to create and manage one. The rules, proofs and error codes behind them: [contract interface](api.md). Real runs: [testnet](testnet.md).

**On Vercel** it runs in the [live site](testnet.md#live-site) since 2026-12-27: one project, a few payments. The other runs in these pages used the [local test issuer](#local-test-issuer).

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
| `check` | too late to know: the ledger may have dropped its record | look for the transfer in the account's history before you pay again |

A function can also be stopped after it sent the payment. To survive that, save the authorization first:

```ts
const call = await preparePayment({ from: payer, feeKey, token, to, amount });
await store.set(orderId, call.save()); // contains the token: keep it private
await call.submit();

// In a later run, for the same order:
await AuthorizedCall.restore(saved, { feeKey }).submit(); // pays only if it was not paid
```

- **Restore it before its token expires.** The ledger may forget used authorizations after that, so an answer is then `check`, never "not paid".
- **Save it again after an error** to keep the hashes of the transactions already sent: they help to find the payment later.
- Text that is not a saved call, or whose call was changed, is refused with `check`.

Before reporting a refusal or a failure, the SDK reads again whether the payment was made after all.

`call.simulate()` asks the network whether the call would pass, and sends nothing.

### What a dishonest RPC server can do

- **It cannot change the payment**: neither recipient, amount, token nor function. The SDK builds the call from your arguments, and signs only if the server asks for exactly that call with nothing nested. It checks again before each attempt.
- **It cannot use one authorization twice**: the ledger refuses.
- **It can lie about the result.** It can report a payment that was not made, or hide one that was. The SDK then answers `expired` with `retry: 'new'`, and a new `pay` pays a second time. For a server payment, the account's daily cap still applies.
- **It can make an authorization last longer.** The SDK sets the expiry from the ledger number that the server reports, 60 ledgers later by default. A server that reports a higher number gets a signature that lives longer, and can keep it and send it later. A server payment still ends with its Vercel token. A plain `Keypair` payment or an owner's approval, such as a withdrawal or `resume`, has no other expiry than the network's own maximum for an authorization. It stays the same call, usable once. This was read in the code, not tried.
- **It can block payments, and raise the network fee**, which the fee key pays.

Use a server you trust: set `STELLAR_RPC_URL`. Requests time out after 10 seconds.

### Many payments at once

Each payment asks Vercel to exchange a token. Vercel documents no limit that we found. Kilo, a third party, [measured on 2026-11-25](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) about 100 exchanges in a burst, then status 429 until the quota refilled, within about 65 seconds, shared by the project or the team. We have not measured ours. Spread large batches, and expect `kind: 'token'` when the quota is used up: nothing was signed, so a new `pay` is safe.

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

**If the RPC server answers but shows no new ledger for 4 minutes,** `submit()` and `settle()` stop with `uncertain`, `retry: 'same'` and `serverStuck: true`: the payment may have been made, so submit the same call again. Give a function more than 4 minutes, or save the call before sending it: one that is stopped earlier reports nothing.

A refusal is normally found by the simulation: nothing is sent, and `hash` is undefined.

With your own transaction code, `refusalCode(events, account)` finds the account's code in the diagnostic events of a simulation or a failed transaction, and `REFUSALS[code]` explains it. `toHex(transaction.hash())` writes the hash as the network and explorers do, for the `Uint8Array` that stellar-sdk returns. If you wait for a transaction yourself, make one `LedgerWatch` for the whole wait: after each `getTransaction` that gives no result, `watch.isStuck(answer.latestLedgerCloseTime)` says whether the server has shown no new ledger for 4 minutes. The result is then unknown: do not pay again. The account command waits this way.

To look at a payment that is already public, `tokenOf(entry)` reads the token in its signed authorization entry, `expiryOf(token)` reads when that token expires, in Unix seconds, and `credentialsOf(entry)` gives the address, nonce and signature. They only read, and check nothing: the contract decides whether a token is valid. `tokenOf` and `credentialsOf` throw a `TypeError` for an entry signed by the source of the transaction. Do not log the token or the signature, which holds it, before the payment is on the ledger: until then the token still allows that payment.

## Where the proof comes from

| Piece | File | To change it |
|---|---|---|
| Token source | [`token-source.ts`](../sdk/src/token-source.ts) | implement `TokenSource`, one function from an audience to a token |
| Proof | [`proof.ts`](../sdk/src/proof.ts) | implement `Prover`, one function from a call hash, and the call it covers, to the entry's `signature`, and use it in `vercelSigner` |

Switching to a signature by Vercel KMS means another `Prover`, but [not only that](architecture.md#switching-to-vercel-kms): the call hash and retries stay, while the way expiry is read and how a wrong signature is reported change.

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

- **To check who can be paid,** run `status --recipient G...` (repeat the option for several). It asks the contract, which answers for one address but cannot list them all. `status --kid <id>` says the same of an issuer key.
- **Check the team and project.** They cannot be changed later, and Vercel's server publishes keys for any team name, so a typing error is not detected.
- **Tokens:** `native` (test XLM), `CODE:ISSUER` or a contract address. The token contract must exist, and recipients need a trustline for an issued asset.
- **When Vercel publishes a new key,** run `add-keys`. The account trusts it after the delay chosen at creation, 24 hours by default.
- **Testnet only.** Other networks are refused.

- **A published key the contract cannot use** is skipped and named. The command fails only if none is left.
- **After a network failure, run the command again.** `fund` and `withdraw` write the transfer to `.emptyenv/pending-transfer.json` before sending it. The next `fund` or `withdraw` looks for it first, for about five minutes at most: if it was made and you ask for the same one, nothing is sent again. The other owner actions can be repeated without harm.
- **After a failure of `create`, read its last lines first.** The account's address and passkey are saved in `.emptyenv/` before the transaction leaves. The message says whether the account exists, does not exist or may exist, and gives the two commands that finish the check, `status` and `resume`. Running `create` again makes a second account. If it may exist, open the link in the message first: a server that is behind makes `status` fail for an account that exists.
- **If the RPC server answers but shows no new ledger for 4 minutes,** a command stops waiting and says that the result is unknown. An owner action can take twice as long: once for its transaction, once for its approval. What was saved stays, so `fund` and `withdraw` continue as above. Open the link in the message, or set `STELLAR_RPC_URL` to another testnet server.
- **If a transfer's result stays unknown,** for example after days, the command gives a link. Look for the transfer there, then delete `.emptyenv/pending-transfer.json`. Run the command again only if the transfer is missing.

### Keys

Keys are read from the environment and are never options. The command does not read `.env`. Missing testnet keys are generated in `.emptyenv/secrets.env`, readable by you alone and ignored by git; later commands load them.

### The owner

The page describes the exact call that the passkey signs, read from that call and not from the command's options. Amounts are also shown in the token's smallest unit. A call the command does not know is refused.

The passkey belongs to `localhost`. It works from any computer where it is synced, with this command. Other pages served on `localhost` can ask to use it, but never without your approval: only approve on the page this command opened.

`--owner test` uses a software key instead, so that tests need nobody. Whoever reads that key controls the account. It prints `TEST OWNER` each time it is used.

## Test

| Command | What it runs |
|---|---|
| `npm test` | unit tests of every package, with a simulated network; the passkey page and the demo site in [a real browser](#browser-of-the-tests) |
| `npm run demo` | the [demo](testnet.md#one-command-demo) on testnet, with throwaway keys and nothing to configure; CI runs its logic on a testnet in memory |
| `npm run site` | the [demo site](demo-site.md) on this computer, on testnet, with throwaway keys and nothing to configure |
| `npm run deploy` | the [live site](deploy.md) on Vercel and testnet; asks first, and `-- --dry-run` only prints the plan; CI runs its logic with a fake Vercel and a testnet in memory |
| `npm run testnet` | the [whole scenario on testnet](testnet.md#sdk-and-command), with throwaway keys; not in CI |

### Browser of the tests

The passkey page, the demo site and `npm run testnet` use the first browser found, headless and with a virtual passkey device:

1. the path in `CHROME_PATH`, which CI sets. A path that names no file is an error;
2. an installed Google Chrome;
3. the newest headless Chromium that Playwright left in `~/Library/Caches/ms-playwright`, on a Mac with Apple silicon.

The output names it: `Browser of the tests: installed Chrome, /Applications/...`. Without any, these tests are skipped, and each one says why.
