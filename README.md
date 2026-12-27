# Emptyenv

**Pay on Stellar from your Vercel app, within a daily cap and an allow list, with no key to the money on the server.** A small fee key stays there: it pays network fees and has no right over the money. Testnet only, not audited, not yet run on Vercel.

## How it works

For each payment the server asks for an identity token made for that exact call, and the account, a Soroban contract that holds the money, checks its own rules, then the token's signature, project, `production` environment and call, before it pays.

```mermaid
flowchart LR
    F[Vercel function] -- "hash of this payment" --> V[Token issuer]
    V -- "signed token for this hash" --> F
    F -- "transfer + token, fees paid by the fee key" --> T[Token contract]
    T -- "authorized?" --> A[Emptyenv account]
    O[Owner's passkey] -- "rules, kill switch, withdrawal" --> A
```

**Try it:** Node 24 or later, no key, account or Rust, under 2 minutes.

```bash
git clone https://github.com/enzoblain/Emptyenv.git && cd Emptyenv && npm run demo
```

**Three proofs** on testnet, with test tokens: [a payment made](https://stellar.expert/explorer/testnet/tx/eb153ceb04105adb78d206f7cc1127b9e966be381b7d30a943090a4da3e4ee5e), [a copied payment refused](https://stellar.expert/explorer/testnet/tx/92a54de15a0a000d31f9b911567f8a1221f1c2558436d781eeddfd2ea73147f5) (8 `Replayed`), [a preview's token refused](https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e) (18 `WrongEnvironment`). The explorer only says "Failed"; the reason is in [our records](docs/testnet.md#one-command-demo), and `npm run demo` prints it.

**More:** [all claims](#claims-and-proof), [architecture](docs/architecture.md), [contract interface](docs/api.md), [SDK](docs/sdk.md).

**State:** **nothing has run on Vercel yet.** Every token so far comes from a local test issuer, and the site is not online.

## The open question

A payment publishes its token on the ledger, so Vercel must refuse to exchange that token for a new one. Kilo, a third party, [measured that refusal](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) on its own Vercel team on 2026-11-25. Ours is still to do: [`npm run deploy`](docs/deploy.md) starts with it. If Vercel accepts, we must switch to [Vercel KMS](https://vercel.com/docs/kms), which is [not built](docs/architecture.md#switching-to-vercel-kms). [What is known](docs/token-spike.md#measured-by-a-third-party).

## Recorded run

![Recording of the local demo site, under a banner saying that its tokens are not from Vercel. A payment is accepted. Then these are refused: no token, the fee key alone, a replay, a preview's token, and with a stolen function token a payment to the thief and one over the daily cap.](docs/images/demo-site.webp)

56 seconds, looping: the local site on Stellar testnet, 2026-12-25. **This is not a run on Vercel:** a local test issuer plays it. Captions added, waits shortened. [Its account and transactions](docs/testnet.md#the-recording).

## The demo

`npm run demo` creates an account on Stellar testnet, pays from it, then attacks it. Each line shows what was expected, what happened, and a transaction link or "simulation".

`npm run site` does the same on a page, at http://localhost:3219. Its keys are thrown away. On a newer Node, ignore the `EBADENGINE` warning for `emptyenv-demo`.

## Why Stellar

- **An account can check a token instead of a signature:** it runs its own code, `__check_auth`.
- **Authorizing a payment and paying its fee are separate:** so the fee key has no right over the money.
- **Each authorization works once:** the network consumes its nonce. A whole payment, RSA check included, [cost 0.0024 XLM](docs/testnet.md#cost) on testnet; the first one cost 0.0149.

## Claims and proof

From 2026-12-25 on testnet, with tokens of the local test issuer. [Testnet evidence](docs/testnet.md) keeps each result: explorer links work until testnet is reset. Account of one demo run: [`CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO`](https://stellar.expert/explorer/testnet/contract/CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO).

| Claim | Proof |
|---|---|
| The account pays with a token made for that exact payment | [1 XLM paid](https://stellar.expert/explorer/testnet/tx/eb153ceb04105adb78d206f7cc1127b9e966be381b7d30a943090a4da3e4ee5e), [1 test USDC paid](https://stellar.expert/explorer/testnet/tx/1aa37a7a9db3489fe036c3f34e14633f7c33a3da69d27e6d214b1b77fe412861) |
| The fee key, the only Stellar key on the server, authorizes nothing | [the demo's attempts](docs/testnet.md#one-command-demo), [`theft.ts`](scripts/demo/theft.ts) (simulation) |
| A payment without a token is refused | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/6378e481729feecd7f8b23ea80e41b6f6931e747beb9f61563f04f4bafcccfd3) |
| A payment copied from the ledger cannot be sent again | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/92a54de15a0a000d31f9b911567f8a1221f1c2558436d781eeddfd2ea73147f5) |
| A token cannot be used for another call | [refused, 16 `WrongAudience`](https://stellar.expert/explorer/testnet/tx/b1c7837e03c99ccdb9e0771d66333edee01ed540b36e0a83147ecf80b3fd6cc9) |
| A preview's token is refused; the same call with a test-issuer token that names production is paid | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e), [paid](https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a) |
| Daily cap, allow list, project and expiry hold | [payment tests](soroban/src/test/payment.rs), [token tests](soroban/src/test/token.rs), refused [7 `OverCap`](https://stellar.expert/explorer/testnet/tx/c750deb5b1b08bd982ddc69a4647b8aaef2cbd818fb9834a09c1581748823d5a) and [19 `Expired`](https://stellar.expert/explorer/testnet/tx/6115a94ade08bda8851b78be1443c5bca85109268033edaa17b60ef15b8e21b8) |
| The owner stops and restarts payments with a passkey (a virtual one in Chrome here) | [paused](https://stellar.expert/explorer/testnet/tx/f75d7ee307b74a00788d69b1c4f7f6e1f4b56f81d7f75b816f0a2828b57679cc), [resumed](https://stellar.expert/explorer/testnet/tx/04e097ee27f0f8984c94324404e835007ede44e03ac47086f8aae9c2e74f7156) |
| The SDK's own retries never pay twice; a new `pay` after an error [can](docs/sdk.md#never-pay-twice) | SDK tests: [retries](sdk/test/authorized-call.test.ts), [expiry](sdk/test/usage.test.ts), [saved payments](sdk/test/saved-call.test.ts) |
| The code on testnet is this source | CI [rebuilds the contract and compares every byte](.github/workflows/ci.yml); `npm run demo` hashes the code of its account |

## The problem

**For whom:** a Vercel app that by itself pays recipients known in advance: contractors, partners, its own treasury. If the account's secret key is in an environment variable, whoever reads it once can send the money anywhere.

- **Official guides show the habit.** Stellar's [x402 quickstart](https://developers.stellar.org/docs/build/agentic-payments/x402/quickstart-guide) reads the payer's key from `.env`, for testnet hot wallets only. The [Stellar Disbursement Platform](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/configuring-sdp) pays out with `DISTRIBUTION_SEED`. Neither runs on Vercel by default, and we have not tried Emptyenv with either.
- **Environment variables get stolen.** In April 2026 an attacker [decrypted variables not marked "sensitive"](https://vercel.com/kb/bulletin/vercel-april-2026-security-incident) of some Vercel customers. In November 2026 CloudSEK [reported over 50,000 credentials](https://www.cloudsek.com/blog/react2keys-react2shell-ai-powered-credential-theft) stolen through the React2Shell flaw. Neither names a Stellar key, and code running in production can pay [within the rules](#limits).
- **Public code does it.** Of 1,500 random results of a search for "stellar" or "soroban", 133 ask for a Stellar secret key in a variable. An AI agent read 50 matches of an earlier run, with no human check: only 6 were clearly a server that pays.

**The evidence of demand is weak:** no user yet, and no direct request found. [Method, sources, limits](docs/problem.md).

## In your payment code

First [create the account](docs/sdk.md#create-and-manage-an-account) with its cap, recipients and passkey, send it money, set `EMPTYENV_ACCOUNT_ID` and a separate fee key, keep OIDC enabled in the Vercel project, and move your code to the SDK's `pay`. Then one line changes:

```ts
// Before: const payer = Keypair.fromSecret(process.env.PAYER_SECRET_KEY!);
const payer = vercelSigner({ account: process.env.EMPTYENV_ACCOUNT_ID! });
```

Full function: [`sdk/examples/payout.ts`](sdk/examples/payout.ts).

## Limits

- **Each new recipient needs the owner's passkey:** not for paying unknown customers.
- **Whoever can deploy to production can pay within the rules;** so can malicious code there, or a stolen function token. Trust the production build too, dependencies included: we know of [no way to tell its token](docs/architecture.md#limits) from a function's.
- **`vercel env pull` should not be enough to pay:** Kilo, a third party, [measured on 2026-11-25](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) that pulled tokens say `environment: development`, which the contract refuses. We have not measured it.
- **A stolen function token works until it expires, also after `resume`:** stay paused until tokens issued before the theft have expired. Vercel documents [two hours](https://vercel.com/docs/oidc/reference), and Kilo [measured](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) that a token exchanged from it keeps the same expiry.
- **A burst of more than about 100 payments may fail:** each needs an exchange, and Kilo [got about 100](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md), then errors for up to about 65 seconds.
- **Vercel is trusted:** whoever holds its signing key can pay within the rules. If the key changes, payments stop until the owner adds the new one and its delay (1 hour to 30 days) passes.
- **A stolen passkey can withdraw everything.** A lost one cannot be recovered.
- **A stolen fee key spends its own XLM and blocks payments,** not the account's money.
- **The cap follows UTC days:** around midnight, up to twice the cap can leave.
- **With Vercel's tokens, each payment would publish** the team, project, environment and deployment names.
- **The RSA verification is written by hand and has not been audited:** Soroban has no host function for it, [as its lists of functions show](docs/architecture.md#limits). It is tested with 275 [official vectors](soroban/testdata/README.md), from Wycheproof and NIST.
- **Vercel only, testnet only.**

## Similar projects

Tying an identity token to one call is not new. What we add: the chain checks which deployment asks for which call, and applies the payment rules.

| | Who holds the key | What the chain verifies | Cap and recipients on chain |
|---|---|---|---|
| **Emptyenv** | Vercel (its token key); only a fee key is on the server | Vercel's signature, project, environment, exact call (test tokens so far) | both |
| **Vercel KMS** (beta) | Vercel | that key's signature | not found |
| **Vercel OIDC + AWS KMS**, not tested by us | AWS | that key's signature | not found |
| **OpenZeppelin smart accounts** | the signers you choose | their signatures and the account's rules | cap; recipients in a release candidate |
| **OpenZeppelin Relayer** | a keystore file, a cloud KMS or Turnkey | that key's signature | not found |
| **Crossmint wallets** | the signer you choose | that signer | offered on Stellar; Crossmint says its rules are enforced on chain, without naming Stellar |
| **LetMeIn** (same hackathon) | the user (passkey), Google for recovery | the passkey, or Google's token for one action | cap on the Google login; recipients not found |
| **Nilkey** | GitHub (its token key) | GitHub's signature, repository, workflow, exact call | allowed calls, for contract upgrades; cap not found |

[The source of each cell](docs/comparison.md), read on 2026-12-26. **Nilkey** has the live proof that we lack, for another use: real GitHub tokens on testnet and a public site, to upgrade contracts, not to pay from a server.

**Why not a KMS key plus an OpenZeppelin account?** It is a sound choice: no token is published, no RSA is written by hand, and the account can hold the cap. But then Vercel or AWS checks the project and environment, not the chain. We have not tried it.

## Unfinished, and next

- **The live run on Vercel:** [`npm run deploy`](docs/deploy.md), so far tested against a fake Vercel.
- The package is not on npm. An audit comes before any real money.

## Built with Stellar

- **Custom account:** [`soroban/src/lib.rs`](soroban/src/lib.rs)
- **RS256 verified in the contract:** [`soroban/src/verifier/`](soroban/src/verifier/)
- **`secp256r1` host function** for the owner's passkey: [`soroban/src/owner.rs`](soroban/src/owner.rs)
- **Authorization entries:** `vercelSigner` is a stellar-sdk `SigningCallback`: [`sdk/src/signer.ts`](sdk/src/signer.ts)
- **Soroban RPC:** simulation with the signed entry: [`sdk/src/transaction.ts`](sdk/src/transaction.ts); nonce read back before a retry: [`sdk/src/usage.ts`](sdk/src/usage.ts)

## Getting started

Node 24 or later. For the contract, also Rust 1.97.1 with the `wasm32v1-none` target and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.0.

```bash
npm ci                             # install and build
npm test                           # unit tests
npm run testnet                    # full run on testnet; needs Chrome, or CHROME_PATH
npm run emptyenv -- --help         # create and manage an account
cd soroban && cargo test && stellar contract build
```

## Project structure

```
soroban/    smart account contract (Rust)
sdk/        vercelSigner and payments (TypeScript)
cli/        account creation and owner command (TypeScript)
contracts/  built contract, and example data shared with its clients
demo/       demo site (Next.js)
scripts/    one-command demo, one-command deployment and problem count (TypeScript)
spike/      Vercel function that measures OIDC tokens
docs/       contract interface, architecture, testnet evidence, roadmap
```

## Team and license

[enzoblain](https://github.com/enzoblain). [Apache License 2.0](LICENSE).
