# Emptyenv

**Pay on Stellar from your Vercel app with no key to the money on the server: the only key left there is a small fee key that pays network fees and has no right over the money.**

Built for **Stellar Hacks: Full Orbit**. Testnet only, not audited.

> **Nothing has run on Vercel yet.** Every identity token so far comes from a local test issuer that plays Vercel, and the site is not online. One question is open and decides the design: a payment publishes its token on the ledger, so would Vercel exchange that published token for a new one? If it would, Vercel's OIDC tokens are out and [Vercel KMS](https://vercel.com/docs/kms) replaces them. One command measures it: [token spike](docs/token-spike.md).

## Recorded run

![Recording of the local demo site on Stellar testnet, under a banner saying that its tokens are test tokens and not from Vercel. A payment of 1 test USDC is accepted. Then these are refused: a payment without a token, the fee key alone, a replayed payment and a preview's token. With a stolen function token, two attempts are refused: a payment to the thief, whose address is not approved, and more than the daily cap.](docs/images/demo-site.webp)

56 seconds, looping: screens of the local site (`npm run site`, below) recorded on 2026-12-25 on Stellar testnet with throwaway keys. **This is not a run on Vercel:** a local test issuer plays it. It is a sequence of still screens with captions added above and below the page, and the waits for testnet, several seconds each, are shortened. [Its account and transactions](docs/testnet.md#the-recording).

## How to run

It takes under 2 minutes with Node 24 or later. No key, account or Rust.

```bash
git clone https://github.com/enzoblain/Emptyenv.git
cd Emptyenv
npm run demo
```

`npm run demo` creates an account on the real Stellar testnet, pays from it, then attacks it: it prints the server's variables and tries to steal with them, replays an old token and pays with a preview's token. Each line shows what was expected, what happened, and a transaction link or the word "simulation". It fails if one differs.

```bash
npm run site
```

The same on a page, at http://localhost:3219 once it says it is ready. Keys are made for the run and thrown away. With a Node newer than 24, npm prints an `EBADENGINE` warning for `emptyenv-demo`: ignore it, that package pins the Node version that Vercel builds with.

## Claims and proof

Transactions are from 2026-12-25 on testnet. Their identity tokens are signed by the local test issuer, not by Vercel. Result, ledger and time of each are written in [testnet evidence](docs/testnet.md), because testnet's RPC servers forget details after about seven days. The explorer links work until testnet is reset. The account of one full `npm run demo` run: [`CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO`](https://stellar.expert/explorer/testnet/contract/CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO).

| Claim | Proof |
|---|---|
| The account pays when the server presents a token made for that exact payment | [1 XLM paid](https://stellar.expert/explorer/testnet/tx/eb153ceb04105adb78d206f7cc1127b9e966be381b7d30a943090a4da3e4ee5e), [1 test USDC paid](https://stellar.expert/explorer/testnet/tx/1aa37a7a9db3489fe036c3f34e14633f7c33a3da69d27e6d214b1b77fe412861) |
| The fee key, the only Stellar key on the server, authorizes nothing | [the demo's attempts](docs/testnet.md#one-command-demo), [`scenario.ts`](scripts/demo/scenario.ts) (simulation) |
| A payment without a token is refused | [failed transaction](https://stellar.expert/explorer/testnet/tx/6378e481729feecd7f8b23ea80e41b6f6931e747beb9f61563f04f4bafcccfd3) |
| A payment copied from the ledger cannot be sent again | [failed transaction](https://stellar.expert/explorer/testnet/tx/92a54de15a0a000d31f9b911567f8a1221f1c2558436d781eeddfd2ea73147f5) |
| A token cannot be used for another call | [failed transaction](https://stellar.expert/explorer/testnet/tx/b1c7837e03c99ccdb9e0771d66333edee01ed540b36e0a83147ecf80b3fd6cc9) |
| A preview's token is refused, and the same call with a test-issuer token that names the production environment is paid | [refused](https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e), [paid](https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a) |
| Daily cap, allow list, project and expiry hold | [payment tests](soroban/src/test/payment.rs), [token tests](soroban/src/test/token.rs), failed transactions [over the cap](https://stellar.expert/explorer/testnet/tx/c750deb5b1b08bd982ddc69a4647b8aaef2cbd818fb9834a09c1581748823d5a) and [expired](https://stellar.expert/explorer/testnet/tx/6115a94ade08bda8851b78be1443c5bca85109268033edaa17b60ef15b8e21b8) |
| The owner stops and restarts payments with a passkey (a virtual one in Chrome here) | [paused](https://stellar.expert/explorer/testnet/tx/f75d7ee307b74a00788d69b1c4f7f6e1f4b56f81d7f75b816f0a2828b57679cc), [resumed](https://stellar.expert/explorer/testnet/tx/04e097ee27f0f8984c94324404e835007ede44e03ac47086f8aae9c2e74f7156) |
| The SDK's own retries never pay twice; a new `pay` after an error [can](docs/sdk.md#never-pay-twice) | SDK tests: [retries](sdk/test/authorized-call.test.ts), [expiry](sdk/test/usage.test.ts), [saved payments](sdk/test/saved-call.test.ts) |
| The code on testnet is this source | CI [rebuilds the contract and compares every byte](.github/workflows/ci.yml); `npm run demo` hashes the code of the account it created |

## The problem

When an app that pays from its server keeps the account's secret key in an environment variable, whoever reads it once can send the money anywhere, from anywhere, and no rule on the account stops them.

Of 1,500 public repositories drawn at random from those matching a search for "stellar" or "soroban", 133 ask for a Stellar secret key in an environment variable, not necessarily the key of an app that pays. An AI agent read 50 matches of an earlier run from short masked excerpts, with no human check: 6 were clearly a server that spends or releases money, 24 another server or service, 12 deployment, tests, tools or examples, and 8 unclear ([method and limits](docs/problem.md)).

## How it works

The money sits in a smart account, a Soroban contract. For each payment the server hashes the exact call and asks Vercel for an identity token whose audience is that hash. The contract verifies the token's RSA signature, issuer, project, `production` environment and hash, then applies its rules: daily cap, allowed recipients, not paused.

```mermaid
flowchart LR
    F[Vercel function] -- "hash of this payment" --> V[Token issuer]
    V -- "signed token for this hash" --> F
    F -- "transfer + token, fees paid by the fee key" --> T[Token contract]
    T -- "authorized?" --> A[Emptyenv account]
    O[Owner's passkey] -- "rules, kill switch, withdrawal" --> A
```

More: [architecture](docs/architecture.md), [contract interface](docs/api.md), [SDK and account command](docs/sdk.md).

## The one-line change

In code already moved to the Emptyenv SDK, which calls its `pay` with a separate fee key, one line changes, the one that creates the payer:

```ts
// Before: const payer = Keypair.fromSecret(process.env.PAYER_SECRET_KEY!);
const payer = vercelSigner({ account: process.env.EMPTYENV_ACCOUNT_ID! });
```

Full function: [`sdk/examples/payout.ts`](sdk/examples/payout.ts). You also create the account once (`npm run emptyenv -- create`), set `EMPTYENV_ACCOUNT_ID` and keep OIDC enabled in the Vercel project. Code that does not use the SDK yet, or signs its transactions with the payer's key, needs more than this line.

## Limits

- **Malicious code in the server, or a stolen function token, pays within the rules:** allowed recipients, daily cap. Code running in a production build may also be able to pay with the build's token (not verified).
- **A stolen function token works until it expires, also after `resume`:** stay paused until tokens issued before the theft have expired. Vercel documents [two hours](https://vercel.com/docs/oidc/reference) for a function token; the life of a token exchanged from it is not documented or measured.
- **Vercel is trusted:** whoever holds its signing key can pay within the rules. If Vercel changes its key, payments stop until the owner adds the new one and its delay (1 hour to 30 days) passes.
- **A stolen passkey can withdraw everything.** A lost one cannot be recovered: the money then only leaves as server payments.
- **A stolen fee key spends its own XLM and blocks payments,** not the account's money. Replace it.
- **The cap follows UTC days:** around midnight, up to twice the cap can leave.
- **With Vercel's tokens, each payment would publish** the team, project, environment and deployment names.
- **The RSA verification is written by hand and has not been audited:** Soroban has no host function for it, in the [version the contract is built with](https://github.com/stellar/rs-soroban-env/blob/v28.0.2/soroban-env-common/env.json) or in [testnet's](https://github.com/stellar/rs-soroban-env/blob/v30.0.1/soroban-env-common/env.json). It is tested with 275 [official vectors](soroban/testdata/README.md), from Wycheproof and NIST.
- **Vercel only. Testnet only. No audit.**

## Similar projects

Tying a signed identity token to one call is not new. What we add is whose identity it is, a server's deployment (this project, production and not preview), with the payment rules in the contract. Read on 2026-12-25:

- **[Nilkey](https://github.com/lidxgoesgiri/nilkey):** the same mechanism for GitHub Actions, to upgrade a contract without a stored key. It is ahead of us: runs on testnet with real GitHub tokens, a public site and API, and a second repository that uses it.
- **[LetMeIn](https://github.com/astrorehan/letmein)** (same hackathon): a Soroban contract checks Google's token, bound to one action, to recover a person's account.
- **[Vercel KMS](https://vercel.com/docs/kms)** (beta): signs without a key in the environment and publishes no token. Vercel [advises one issuer per project and environment](https://vercel.com/docs/kms#best-practices), so a contract trusting that key gets the separation, enforced by Vercel rather than read by the contract. We found no spending limit in its documentation. KMS with a cap in the contract is our [fallback](docs/token-spike.md#choice-and-switch-rule), [more than a small change](docs/architecture.md#switching-to-vercel-kms).

Zero-knowledge Google logins on Stellar ([StellaRay](https://github.com/Adwaitbytes/StellaRay), [stellar-zklogin](https://github.com/nobak-net/stellar-zklogin)) are a different approach.

## Unfinished, and next

- **The live run on Vercel:** measure the tokens, choose OIDC or KMS, put the site online with [`npm run deploy`](docs/deploy.md), so far only tested against a fake Vercel.
- The package is not on npm. An audit comes before any real money.

## Built with Stellar

- **Soroban custom account** (`__check_auth`): [`soroban/src/lib.rs`](soroban/src/lib.rs)
- **RS256 verified in the contract,** [about 23 M instructions per payment](docs/testnet.md#cost): [`soroban/src/verifier/`](soroban/src/verifier/)
- **`secp256r1` host function** for the owner's passkey: [`soroban/src/owner.rs`](soroban/src/owner.rs)
- **Authorization entries:** `vercelSigner` is a stellar-sdk `SigningCallback`: [`sdk/src/signer.ts`](sdk/src/signer.ts)
- **Soroban RPC:** simulation with the signed entry: [`sdk/src/authorized-call.ts`](sdk/src/authorized-call.ts); nonce read back before a retry: [`sdk/src/usage.ts`](sdk/src/usage.ts)

## Getting started

Node 24 or later. To build the contract, also Rust 1.97.1 with the `wasm32v1-none` target and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.0.

```bash
npm ci                             # install and build
npm test                           # unit tests of every package
npm run testnet                    # SDK and account command, on testnet (passkey part: needs Chrome, or CHROME_PATH)
npm run emptyenv -- --help         # create and manage an account
```

```bash
cd soroban
cargo test
stellar contract build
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

## Team

[enzoblain](https://github.com/enzoblain)

## License

[Apache License 2.0](LICENSE)
