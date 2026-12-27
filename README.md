# Emptyenv

**Live: [emptyenv-demo.vercel.app](https://emptyenv-demo.vercel.app)**, on Stellar testnet with real Vercel tokens.

**Pay on Stellar from your Vercel app, within a daily cap and an allow list, with no key to the money on the server.** A small fee key stays there: it pays network fees and has no right over the money. Not audited.

**Live proof,** made with that site on 2026-12-27, with tokens signed by Vercel. The explorer only says "Failed": [our records](docs/testnet.md#live-site) give the reason.

- [It paid 1 test USDC](https://stellar.expert/explorer/testnet/tx/8a1f367ea1a39e6c70e4977a2f3717761b02f51b318fe90afe53529d1d77e56d).
- [The same payment, copied and sent again, was refused](https://stellar.expert/explorer/testnet/tx/18fb9e932af357ba986cf5c55063ec2be7fdfc87342e588b2b485abe042d0436) (8 `Replayed`).
- [A payment asked by a preview deployment was refused](https://stellar.expert/explorer/testnet/tx/cd48dda87d9f620a75ca8dfd2dfce8b47f38687cc69b85ecd2c61e6d8af21491) (18 `WrongEnvironment`).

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

**Try it:** press the buttons of the site, or run the same with test tokens: Node 24 or later, no key, account or Rust, under 2 minutes.

```bash
git clone https://github.com/enzoblain/Emptyenv.git && cd Emptyenv && npm run demo
```

## Measured on Vercel

A payment publishes its token on the ledger, so Vercel must refuse to exchange that token for a new one. **It refused, by the three paths we tried:** [our measurement](docs/token-spike.md#measured-by-us), once, on one team, 2026-12-27. Kilo, a third party, [saw the direct path refused too](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) on its own team in November. Vercel does not document it, so it could change. The fallback is [Vercel KMS](docs/architecture.md#switching-to-vercel-kms), not built.

## The demo

`npm run demo` creates an account on testnet, pays from it, then attacks it. `npm run site` does it on a page, at http://localhost:3219. Both use the local test issuer. On a newer Node, ignore the `EBADENGINE` warning.

![Recording of the local demo site, whose banner says its tokens are not from Vercel: a payment is accepted, then thefts outside the rules, a replay and a preview's token are refused.](docs/images/demo-site.webp)

56 seconds, 2026-12-25, captions added, waits shortened. **Not the live site:** it ran on a computer, with the test issuer. [Account and transactions](docs/testnet.md#the-recording).

## Built with Stellar

- **An account can check a token instead of a signature:** `__check_auth` is [our own code](soroban/src/lib.rs), with [RS256](soroban/src/verifier/) for the token and `secp256r1` for [the passkey](soroban/src/owner.rs).
- **Authorizing a payment and paying its fee are separate,** so the fee key has no right over the money. The SDK [signs the authorization](sdk/src/signer.ts) with the token.
- **Each authorization works once:** the network consumes its nonce, which the SDK [reads back](sdk/src/usage.ts) before a retry. A payment, RSA check included, [cost 0.0025 XLM](docs/testnet.md#cost) on testnet with a real Vercel token (the first: 0.0150).

## Claims and proof

**Live** means on Vercel, 2026-12-27, account [`CAYTSQRUJ4YWFZGDCH7OQEXPDVD4YY2KKJNIEWMQZ6GMRONGD4U53GD6`](https://stellar.expert/explorer/testnet/contract/CAYTSQRUJ4YWFZGDCH7OQEXPDVD4YY2KKJNIEWMQZ6GMRONGD4U53GD6). The rest used the test issuer, 2026-12-25. Links work until testnet is reset; [our records](docs/testnet.md) stay.

| Claim | Proof |
|---|---|
| The account pays with a token made for that exact payment | **Live:** [1 test USDC paid](https://stellar.expert/explorer/testnet/tx/8a1f367ea1a39e6c70e4977a2f3717761b02f51b318fe90afe53529d1d77e56d). Test issuer: [1 XLM paid](https://stellar.expert/explorer/testnet/tx/eb153ceb04105adb78d206f7cc1127b9e966be381b7d30a943090a4da3e4ee5e) |
| The fee key, the only Stellar key on the server, authorizes nothing | [the demo's attempts](docs/testnet.md#one-command-demo), [`theft.ts`](scripts/demo/theft.ts) (simulation) |
| No token, a copied payment, or a token for another call: refused | **Live:** [10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/8a46fd74cd86abc999c21798c20bbc1cf0e671cbe29dd7c30107c54528805b5b), [8 `Replayed`](https://stellar.expert/explorer/testnet/tx/18fb9e932af357ba986cf5c55063ec2be7fdfc87342e588b2b485abe042d0436). Test issuer: [16 `WrongAudience`](https://stellar.expert/explorer/testnet/tx/b1c7837e03c99ccdb9e0771d66333edee01ed540b36e0a83147ecf80b3fd6cc9) |
| A preview's token is refused; the same call with a production token of the test issuer is paid | **Live:** [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/cd48dda87d9f620a75ca8dfd2dfce8b47f38687cc69b85ecd2c61e6d8af21491). Test issuer: [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e), [paid](https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a) |
| Daily cap, allow list, project and expiry hold | [payment tests](soroban/src/test/payment.rs), [token tests](soroban/src/test/token.rs), refused [7 `OverCap`](https://stellar.expert/explorer/testnet/tx/c750deb5b1b08bd982ddc69a4647b8aaef2cbd818fb9834a09c1581748823d5a) and [19 `Expired`](https://stellar.expert/explorer/testnet/tx/6115a94ade08bda8851b78be1443c5bca85109268033edaa17b60ef15b8e21b8) |
| The owner stops and restarts payments with a passkey (a virtual one in Chrome) | [paused](https://stellar.expert/explorer/testnet/tx/f75d7ee307b74a00788d69b1c4f7f6e1f4b56f81d7f75b816f0a2828b57679cc), [resumed](https://stellar.expert/explorer/testnet/tx/04e097ee27f0f8984c94324404e835007ede44e03ac47086f8aae9c2e74f7156) |
| The SDK's own retries never pay twice; a new `pay` after an error [can](docs/sdk.md#never-pay-twice) | SDK tests: [retries](sdk/test/authorized-call.test.ts), [refusals](sdk/test/rejected.test.ts), [expiry](sdk/test/usage.test.ts), [saved payments](sdk/test/saved-call.test.ts) |
| The code on testnet is this source | CI [rebuilds the contract and compares every byte](.github/workflows/ci.yml); `npm run demo` hashes the code of its account |

## The problem

**For whom:** a Vercel app that by itself pays recipients known in advance: contractors, partners, its own treasury. With a secret key in an environment variable, whoever reads it once can send the money anywhere.

- **Official guides show the habit.** Stellar's [x402 quickstart](https://developers.stellar.org/docs/build/agentic-payments/x402/quickstart-guide) reads the payer's key from `.env`, for testnet hot wallets only. The [Stellar Disbursement Platform](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/configuring-sdp) pays out with `DISTRIBUTION_SEED`. Neither runs on Vercel by default, and we have not tried Emptyenv with either.
- **Environment variables get stolen.** In April 2026 an attacker [decrypted variables not marked "sensitive"](https://vercel.com/kb/bulletin/vercel-april-2026-security-incident) of some Vercel customers. In November 2026 CloudSEK [reported over 50,000 credentials](https://www.cloudsek.com/blog/react2keys-react2shell-ai-powered-credential-theft) stolen through the React2Shell flaw. Neither names a Stellar key.
- **Public code does it.** Of 1,500 random results of a search for "stellar" or "soroban", 133 ask for a Stellar secret key in a variable. An AI agent, unchecked, read 50 matches of an earlier run: 6 were clearly a server that pays.
- **The evidence of demand is weak:** no user yet, and no direct request found. [Method, sources, limits](docs/problem.md).

## In your payment code

First [create the account](docs/sdk.md#create-and-manage-an-account) with its cap, recipients and passkey, fund it, set `EMPTYENV_ACCOUNT_ID` and a separate fee key, keep OIDC enabled on Vercel, and move your code to the SDK's `pay` ([full function](sdk/examples/payout.ts)). Then one line changes:

```ts
// Before: const payer = Keypair.fromSecret(process.env.PAYER_SECRET_KEY!);
const payer = vercelSigner({ account: process.env.EMPTYENV_ACCOUNT_ID! });
```

## Limits

- **Each new recipient needs the owner's passkey:** not for paying unknown customers.
- **Whoever can deploy to production can pay within the rules;** so can malicious code there, or a stolen function token. Trust the build and its dependencies too: we know of [no way to tell its token](docs/architecture.md#limits) from a function's.
- **`vercel env pull` should not be enough to pay.** Not measured by us: Kilo [found on 2026-11-25](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) that pulled tokens say `environment: development`, which the contract refuses.
- **A stolen function token works until it expires, also after `resume`:** stay paused until tokens issued before the theft have expired. They live two hours, as [documented](https://vercel.com/docs/oidc/reference) and [measured](docs/token-spike.md#measured-by-us). A **payment token** stolen before use only allows [its exact payment](docs/architecture.md#a-payment-token-stolen-before-use), once.
- **A burst of more than about 100 payments may fail:** each needs an exchange; Kilo, not us, [got about 100](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md), then errors for up to about 65 seconds.
- **Only for Vercel, which is trusted:** whoever holds its signing key can pay within the rules. If the key changes, payments stop until the owner adds the new one and its delay (1 hour to 30 days) passes.
- **A stolen passkey can withdraw everything;** a lost one cannot be recovered. A stolen fee key spends its own XLM and blocks payments.
- **A dishonest RPC server can [make a signature last longer](docs/sdk.md#what-a-dishonest-rpc-server-can-do).**
- **The cap follows UTC days:** around midnight, up to twice the cap can leave.
- **Each payment publishes** the names and Vercel identifiers of the team and project, the environment, the deployment and the plan of the team.
- **The RSA verification is written by hand and has not been audited:** [Soroban has no host function for it](docs/architecture.md#limits). Tested with 275 [official vectors](soroban/testdata/README.md), from Wycheproof and NIST.

## Similar projects

Tying a token to one call is not new. We add: the chain checks which deployment asks for which call, and applies the payment rules.

| | Who holds the key | What the chain verifies | Cap and recipients on chain |
|---|---|---|---|
| **Emptyenv** | Vercel (its token key); only a fee key is on the server | Vercel's signature, project, environment, exact call | both |
| **Vercel KMS** (beta) | Vercel | that key's signature | not found |
| **Vercel OIDC + AWS KMS**, not tested by us | AWS | that key's signature | not found |
| **OpenZeppelin smart accounts** | the signers you choose | their signatures and the account's rules | cap; recipients in a release candidate |
| **LetMeIn** (same hackathon) | the user (passkey), Google for recovery | the passkey, or Google's token for one action | cap on the Google login; recipients not found |
| **Nilkey** | GitHub (its token key) | GitHub's signature, repository, workflow, exact call | allowed calls, for contract upgrades; cap not found |

[Sources, plus OpenZeppelin Relayer and Crossmint](docs/comparison.md), read 2026-12-26. **Nilkey** also has a public site and testnet runs with real tokens, for another use: upgrading contracts from GitHub.

**Why not a KMS key plus an OpenZeppelin account?** It is a sound choice: no token is published, no RSA is written by hand, and the account can hold the cap. But Vercel or AWS then checks the project and environment, not the chain. We have not tried it.

## Unfinished, and next

The package on npm; the quota, build and `vercel env pull` tokens measured by us; an audit before real money.

## Getting started

Node 24 or later. For the contract, Rust 1.97.1 with the `wasm32v1-none` target and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.0.

```bash
npm ci && npm test                 # install, build, unit tests
npm run testnet                    # full run on testnet; needs Chrome, or CHROME_PATH
npm run emptyenv -- --help         # create and manage an account
cd soroban && cargo test && stellar contract build
```

## Project structure

```
soroban/    smart account contract
sdk/        vercelSigner and payments
cli/        account creation and owner command, code shared by demo/ and scripts/
contracts/  built contract and shared example data
demo/       demo site
scripts/    demo, deployment and problem count
spike/      Vercel function that measures OIDC tokens
docs/       interface, architecture, evidence, roadmap
```

## Team and license

[enzoblain](https://github.com/enzoblain). [Apache License 2.0](LICENSE).
