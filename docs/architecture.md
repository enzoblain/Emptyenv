# Architecture

The account contract, the [SDK and the account command](sdk.md) and the [demo site](demo-site.md) are built and tested on testnet. The site runs on Vercel since 2026-12-27: https://emptyenv-demo.vercel.app.

```mermaid
sequenceDiagram
    participant S as Vercel function
    participant V as Token issuer
    participant T as Token contract
    participant A as Emptyenv account
    S->>S: hash this exact payment
    S->>V: token with audience = hash
    V-->>S: signed token
    S->>T: transfer(account, shop, amount), fees paid by the fee key
    T->>A: is this authorized? (token attached)
    A->>A: compute the hash, check rules, token and replay
    A-->>T: yes, or the whole transaction fails
    T->>T: move the money
```

On [the live site](testnet.md#live-site) the issuer is Vercel. The one-command demo, the local site and the tests use a **local test issuer**.

## Who can do what

| Holder | Can | Cannot |
|---|---|---|
| Fee key, on the server | submit transactions and pay their fees; a thief can also send away its whole balance or change its signers, so that payments stop until the server gets a new fee key | move the account's money or change its rules |
| Production function of the project | pay allowed recipients in one token, under the daily cap | change a rule, call anything else |
| Owner's passkey | everything, including withdrawing | |
| Anyone who reads a used token on the ledger | nothing with that token, unless Vercel exchanges it for another audience. [Vercel refused](token-spike.md#measured-by-us) when we tried, on 2026-12-27; it does not document this | |
| Thief of a payment token not used yet | [make that exact payment](#a-payment-token-stolen-before-use), once | change its recipient or amount. Vercel refused to exchange such a token when we tried, once |

## Modules of the contract

| File | Role |
|---|---|
| [`lib.rs`](../soroban/src/lib.rs) | public interface, authorization, call hash, stored settings |
| [`payment.rs`](../soroban/src/payment.rs) | checks of a server payment (token, recipient, cap, pause), replay |
| [`verifier/mod.rs`](../soroban/src/verifier/mod.rs) | `CallVerifier`, the only thing the rest knows about the server's proof |
| [`verifier/token.rs`](../soroban/src/verifier/token.rs) | JWT and claims, trusted keys and their delay |
| [`verifier/rsa.rs`](../soroban/src/verifier/rsa.rs) | RSA PKCS#1 v1.5 with SHA-256 |
| [`owner.rs`](../soroban/src/owner.rs) | passkey assertion |
| [`json.rs`](../soroban/src/json.rs), [`base64url.rs`](../soroban/src/base64url.rs) | strict readers used by both proofs |

The order of the code decides the order of the functions in the compiled contract. Moving code between these files can therefore change the bytes without changing the behavior, and CI refuses a build that differs from [`contracts/emptyenv_account.wasm`](../contracts/emptyenv_account.wasm), the contract that runs on testnet. This is why the storage keys and helpers stay in `lib.rs`: moving them out, or only the reading of the day's total, was tried and changed the bytes.

## A payment token stolen before use

A payment token lives as long as the function's token it comes from: up to two hours. Someone who takes one before its payment is on the ledger can only make that payment:

- **The call is fixed.** The contract computes the [call hash](../soroban/src/lib.rs) from the call that the network shows it: network, account, token contract, function, recipient, amount, and the network's own hash of the nonce and the expiration ledger. A token whose `aud` is another hash is refused (16 `WrongAudience`).
- **The thief needs the nonce and the expiration ledger too.** They are in the signed authorization, not in the token. With both, the thief can send the payment that the server wanted, and pays its fee.
- **It works once,** until the authorization's expiration ledger, by default 60 ledgers after it was made, or the token's expiry, whichever comes first.
- **The rules still apply:** cap, recipients and pause.

This was read in the code and is covered by the contract's [token](../soroban/src/test/token.rs) and [payment](../soroban/src/test/payment.rs) tests. On the live site only a used token was tried on another payment, in simulation. **A stolen function token is worse:** it can be exchanged for new payment tokens until it expires: see [Limits](#limits).

## Switching to Vercel KMS

The [fallback](token-spike.md#choice-and-switch-rule), kept in case Vercel one day lets an exchanged token be exchanged again. **None of it is built or tested.** Vercel's documentation, read on 2026-12-27, leaves two routes. In both, Vercel checks the project and environment before it signs, and the chain no longer does by itself.

### A signature over the call hash (`ES256`)

- **Contract:** another verifier replaces `verifier/token.rs`, `verifier/rsa.rs`, the functions on keys and identity, and errors 10 to 21. The call hash, rules and replay protection stay.
- **Clients:** the account command, a new `Prover`, [`usage.ts`](../sdk/src/usage.ts), which reads the expiry from the token, the demo, the site and the deployment. A wrong signature stops the host without a contract error code, so the SDK would report `failed`, not `refused`.
- **Security: a stolen function token could sign payments for later,** valid as long as the authorization allows, which can be months. The contract receives only a hash of the authorization, so it cannot see that date. After a theft, the owner would have to remove the KMS key before resuming, so the new verifier needs a way to do it.

### A token signed by KMS (`RS256`): documented, untested

On paper the present contract could read such a token without a change to its code.

- **Documented:** [`RS256` with a `kid`](https://vercel.com/docs/kms), `nbf` and `exp` [set by KMS](https://vercel.com/docs/kms/ts-sdk-reference#signjwt), a [key set for each issuer](https://vercel.com/docs/kms#public-discovery-and-verification), and [claims imposed by a project grant](https://vercel.com/docs/kms/concepts/claims), which would have to impose `project_id` and `environment`. KMS is in beta; [10,000 signatures cost $0.03](https://vercel.com/docs/kms/pricing).
- **Not documented, to measure first:** the size and exponent of the RSA key (the contract accepts only 2048 bits and 65537), the exact `iss`, whether `aud` is kept as given, the size of the token, its longest lifetime, and the [rate limit](https://vercel.com/docs/rest-api/kms/sign-a-token).
- **What would change:** a `TokenSource` that calls `signJWT`, and an account command that knows KMS issuers. An existing account cannot switch, because its issuer is fixed: the owner makes a new one. A preview would be refused by KMS, before any token exists.
- **Security:** whoever manages KMS in the Vercel team could change the grant. A thief with a function token could also prepare payments for later: the contract refuses a token with more than 24 hours left, but accepts it once less remains. After a theft, the owner would remove the KMS key and add a new one, never the same one again, and payments would stop during its delay.

## Modules of the clients

| File | Role |
|---|---|
| [`sdk/src/signer.ts`](../sdk/src/signer.ts) | `vercelSigner`, used where stellar-sdk takes a `Keypair` |
| [`sdk/src/call-hash.ts`](../sdk/src/call-hash.ts) | call hash, checked against [`contracts/call-hash.json`](../contracts/call-hash.json) |
| [`sdk/src/proof.ts`](../sdk/src/proof.ts), [`token-source.ts`](../sdk/src/token-source.ts) | get the Vercel token and make it the proof; only `authorization-entry.ts` also looks inside it |
| [`sdk/src/payment.ts`](../sdk/src/payment.ts) | `pay` and `preparePayment`: a token transfer as one authorized call |
| [`sdk/src/authorize.ts`](../sdk/src/authorize.ts) | first simulation, check that the server asks for the requested call, signature |
| [`sdk/src/authorized-call.ts`](../sdk/src/authorized-call.ts) | one authorization: sending, retries, waiting for the result |
| [`sdk/src/usage.ts`](../sdk/src/usage.ts) | whether the ledger holds the authorization as used, which makes a retry safe |
| [`sdk/src/ledger-watch.ts`](../sdk/src/ledger-watch.ts) | notices an RPC server that answers but shows no new ledger, which ends the wait |
| [`sdk/src/saved-call.ts`](../sdk/src/saved-call.ts) | text of a saved call, readable by later versions |
| [`sdk/src/transaction.ts`](../sdk/src/transaction.ts) | the transaction of a call: building, second simulation, fee key's signature |
| [`sdk/src/authorization-entry.ts`](../sdk/src/authorization-entry.ts) | reading a signed entry and its token, and comparing it with the requested call; three of its functions are [public](sdk.md#never-pay-twice), for the demo and the site |
| [`sdk/src/network.ts`](../sdk/src/network.ts) | which RPC server, reading an account, describing a network failure without the token |
| [`sdk/src/errors.ts`](../sdk/src/errors.ts) | `EmptyenvError`, and the account's reasons for a refusal |
| [`sdk/src/hex.ts`](../sdk/src/hex.ts) | bytes in hexadecimal, for the audience of a token and transaction hashes |
| [`sdk/src/testing.ts`](../sdk/src/testing.ts) | local test issuer, a separate entry point |
| [`cli/src/main.ts`](../cli/src/main.ts), [`options.ts`](../cli/src/options.ts) | reads the command line, holds the help and starts the right command |
| [`cli/src/create.ts`](../cli/src/create.ts), [`manage.ts`](../cli/src/manage.ts) | the `create` command, and the commands on an account that exists |
| [`cli/src/deployment.ts`](../cli/src/deployment.ts) | creates an account, and compares it with the settings that were asked for |
| [`cli/src/issuer.ts`](../cli/src/issuer.ts) | whose tokens an account trusts: Vercel's address for a team, and the published keys that the contract can use |
| [`cli/src/account.ts`](../cli/src/account.ts) | reads an account as it is on the ledger |
| [`cli/src/owner-action.ts`](../cli/src/owner-action.ts) | what the owner can do: the calls, their words, their approval |
| [`cli/src/transfer.ts`](../cli/src/transfer.ts) | funds and withdrawals, never made twice for one request |
| [`cli/src/network.ts`](../cli/src/network.ts), [`explorer.ts`](../cli/src/explorer.ts) | testnet: sending and following transactions the owner does not authorize, reading contracts, balances and amounts; public pages to look at, whose address the site's pages also use |
| [`cli/src/scval.ts`](../cli/src/scval.ts) | encodes values as the contracts expect them |
| [`cli/src/owner.ts`](../cli/src/owner.ts), [`test-keys.ts`](../cli/src/test-keys.ts) | the owner's proof; software keys for automated runs |
| [`cli/src/store.ts`](../cli/src/store.ts) | generated testnet keys, account records and the pending transfer, on disk |
| [`cli/src/passkey.ts`](../cli/src/passkey.ts) | local page where the owner uses a passkey |
| [`cli/shared/ledger.ts`](../cli/shared/ledger.ts) | sends refused calls on purpose, which the SDK never does, and copies a public payment |
| [`cli/shared/patiently.ts`](../cli/shared/patiently.ts), [`send-once.ts`](../cli/shared/send-once.ts) | repeats a step while testnet is unreachable; sends a transaction, and follows it instead of sending it again |
| [`cli/shared/proofs.ts`](../cli/shared/proofs.ts) | the bad proofs that both the demo and the site try, and the token of a public payment |
| [`cli/shared/test-account.ts`](../cli/shared/test-account.ts), [`usdc.ts`](../cli/shared/usdc.ts) | a new account that trusts a test issuer; test USDC bought for a new account |
| [`scripts/demo/scenario.ts`](../scripts/demo/scenario.ts) | one-command demo, in order: a new account ([`setup.ts`](../scripts/demo/setup.ts)), a payment, the thief ([`theft.ts`](../scripts/demo/theft.ts)), what else is refused ([`refusals.ts`](../scripts/demo/refusals.ts)), the pause. [`submit-once.ts`](../scripts/demo/submit-once.ts) repeats a payment without making it twice |
| [`scripts/demo/proofs.ts`](../scripts/demo/proofs.ts) | the forged and malformed proofs that only the demo tries |
| [`scripts/deploy/steps.ts`](../scripts/deploy/steps.ts) | one-command deployment, in order: the team, the [token spike](token-spike.md) ([`spike.ts`](../scripts/deploy/spike.ts)), the site ([`publish.ts`](../scripts/deploy/publish.ts)) and its refused preview ([`preview.ts`](../scripts/deploy/preview.ts)) |
| [`scripts/deploy/progress.ts`](../scripts/deploy/progress.ts) | what the deployment saves before each step, so that a repeated run never creates or pays twice |
| [`scripts/deploy/preview-access.ts`](../scripts/deploy/preview-access.ts) | the temporary access to previews: revoked at the end of each run, or the user is told where to remove it |
| [`demo/components/demo.tsx`](../demo/components/demo.tsx) | layout of the [demo site](demo-site.md)'s steps, one file each: [`payment-step.tsx`](../demo/components/payment-step.tsx), [`steal-step.tsx`](../demo/components/steal-step.tsx), [`replay-step.tsx`](../demo/components/replay-step.tsx), [`preview-step.tsx`](../demo/components/preview-step.tsx); the last three share [`attack-step.tsx`](../demo/components/attack-step.tsx) |
| [`demo/components/use-payment.ts`](../demo/components/use-payment.ts) | the visitor's payment in the browser: started once, kept until its result is known |
| [`demo/lib/server/attacks.ts`](../demo/lib/server/attacks.ts), [`payment.ts`](../demo/lib/server/payment.ts) | what the site's server does for the visitor: the attacks, and the one payment |
| [`demo/lib/server/settings.ts`](../demo/lib/server/settings.ts), [`site.ts`](../demo/lib/server/site.ts) | the site's variables and fixed amounts; the site once it can pay, or why it cannot |
| [`demo/lib/server/account-state.ts`](../demo/lib/server/account-state.ts), [`status.ts`](../demo/lib/server/status.ts), [`recent-payments.ts`](../demo/lib/server/recent-payments.ts) | read from the ledger: the account's state, kept three seconds for close requests, and its latest payments |
| [`demo/lib/server/patient.ts`](../demo/lib/server/patient.ts), [`in-turn.ts`](../demo/lib/server/in-turn.ts) | repeats a step while testnet is unreachable; sends one transaction after the other |
| [`demo/lib/server/`](../demo/lib/server), other files | the site's identity and variables, usage limits, sealed payments, safe errors |
| [`demo/local/`](../demo/local) | runs the site on a computer, with a new account and the test issuer |

**Imports go one way:** `demo/` and `scripts/` use `cli/`, which uses the public exports of `sdk/`. What both need beyond the account command is in `cli/shared/`, which is not part of the built command, and their testnet in memory is in `cli/test/shared/`. `scripts/` takes only types from `demo/`: the deployment reads the site's answers with the types of [`types.ts`](../demo/lib/types.ts).

## Traps and answers

| Trap | Answer |
|---|---|
| Another call hides behind the checked one | An authorization must hold exactly one call. The host lists sub-invocations too, so they are refused. |
| Several payments in one transaction | Each needs its own token, and they share the cap. |
| Token reused for another payment | The contract computes the hash from the call the host shows it. |
| Payment sent twice after a lost answer | The SDK retries with the same authorization, and reads on the ledger whether it was used. |
| RPC server that swaps the recipient or the amount | The SDK signs only the call it built itself, and the owner's page describes that same call. |
| Record of a used authorization dropped by the ledger | The SDK then answers "unknown, check the history", never "not paid". |
| Token in a log or an error | The SDK keeps only error codes: diagnostic events, network errors and the token endpoint's errors can hold a token. |
| Replay | The host's nonce is part of the hash and is consumed once. The contract also remembers each used hash until its token expires, counted at one ledger per second so that the record always outlives the token. |
| Same passkey for two accounts | The hash includes the account and the network. |
| Zero, negative or huge amounts | Refused before the cap is counted, with checked arithmetic. |
| Refused transaction still counted in the cap | Impossible: a refusal rolls back everything. |
| A server token changes the rules | It is accepted for `transfer` on the token contract only. |
| Initialized by someone else, or twice | The constructor runs inside the deployment, once. The address depends on the deployer and the salt. |
| Malicious upgrade | There is no upgrade function. To change the code, the owner moves the funds to a new account. |
| Key replaced without waiting | A registered `kid` is never overwritten; adding it again after removal restarts the delay. |
| Storage expires | A payment renews the instance, recipient and key it uses for 90 days. An expired one is archived, not deleted: since protocol 23 a transaction restores the archived entries it uses ([CAP-0066](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0066.md)). Not tested with this account. |

The contract does not renew its own code: that costs tens of XLM and would fall on one payment. Anyone can do it with [`stellar contract extend`](testnet.md#keep-it-alive); archived code should be restored the same way by the next transaction that uses it, at its sender's cost. This has not been tested.

## Limits

- **Each new recipient needs the owner's passkey.** The account refuses any other (6 `UnknownRecipient`), so it suits recipients known in advance, not unknown customers.
- **Whoever can deploy to production can pay within the rules.** So can malicious code in the production function, or a stolen function token.
- **A colleague with `vercel env pull` should not be able to pay.** Vercel [documents](https://vercel.com/docs/oidc/reference) `development` as an environment of its own, whose tokens last 12 hours and name the user. Kilo, a third party, [measured on 2026-11-25](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) that tokens pulled for `preview`, `production` and `staging` all say `environment: development`. The contract accepts only `production` (18 `WrongEnvironment`). We have not measured it ourselves.
- **A stolen function token cannot be revoked.** It stays usable until it expires, and works again after `resume`: stay paused until the tokens issued before the theft have expired. A function token lasts [two hours](https://vercel.com/docs/oidc/reference). The thief can exchange it for payment tokens while it is valid. Those keep the expiry of the function's token: [we measured it](token-spike.md#measured-by-us), and so did [Kilo](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md), a third party. Vercel does not document it, and the contract only refuses a token that has more than 24 hours left. [A payment token](#a-payment-token-stolen-before-use) allows much less.
- **A stolen fee key** cannot touch the account's money, but can spend its own balance and block payments until the server gets a new one.
- **Each payment publishes its token**, which holds the names and Vercel identifiers of the team and project, the environment, the deployment's identifier and the team's plan.
- **Vercel is trusted:** whoever holds its signing key can pay within the rules.
- **A production build may be able to pay** with its own token, which Vercel [documents](https://vercel.com/docs/oidc/reference) as lasting one hour. The contract checks the environment, not the kind of token, and we know of no claim that tells them apart: Kilo, a third party, [found on 2026-11-25](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md) that `scope` only repeats `sub` in the tokens it measured, and concludes that build code must be trusted like the deployment's own. So trust everything that runs in a production build, dependencies included. We have not measured a build's token.
- **A burst of payments may hit Vercel's quota.** Each payment needs a new exchange. The same third party measured about 100 in a burst, then refusals until the quota refilled, within about 65 seconds, for the project or the whole team. Vercel documents no limit that we found, and we have not measured ours. See [what was measured](token-spike.md#measured-by-a-third-party).
- **The cap follows UTC days.** Around midnight, up to twice the cap can leave in a short time.
- **The owner's passkey is the only way to recover.** If it is lost, funds can only leave as server payments. Use a synced passkey.
- **The key delay protects against a wrong key, not a stolen passkey**, which can withdraw at once.
- **Vercel changing its keys** with less notice than the delay stops payments until the new key is active. The owner can still withdraw.
- **Renaming the Vercel team** may change the issuer. The account must then be replaced.
- **The RSA verification is written by hand and has not been audited.** Soroban has no host function for it: none is in the list of [version 28.0.2](https://github.com/stellar/rs-soroban-env/blob/v28.0.2/soroban-env-common/env.json), which the contract is built with, or of [version 30.0.1](https://github.com/stellar/rs-soroban-env/blob/v30.0.1/soroban-env-common/env.json), for the protocol that testnet runs (30, read on 2026-12-26). It is tested with 275 [official vectors](../soroban/testdata/README.md): 257 from Wycheproof and 18 from NIST.
- **Three known vulnerabilities are in the contract's lockfile, not in the deployed code.** On 2026-12-26 `cargo audit` reports `crypto-bigint` 0.5.5 (RUSTSEC-2026-0387), `curve25519-dalek` 4.1.3 (RUSTSEC-2026-0620) and `rsa` 0.9.10 (RUSTSEC-2023-0071). `cargo tree --locked -e normal --target wasm32v1-none` lists none of them: only native builds, such as the tests, use them. No compatible update fixes them: `elliptic-curve` 0.13 and `ed25519-dalek` 2.2, used by the test host of soroban-sdk 28, require the affected versions of the first two, and `rsa` is fixed only from 0.10, an incompatible version.
- **`cargo audit` also warns about three other packages:** `chrono` 0.4.46 and `paste` 1.0.15, unmaintained and absent from that tree, and `heapless` 0.8.0, unsound, which that tree does list. soroban-sdk uses `heapless` through `stellar-strkey`, only in code that is not compiled for WebAssembly.
- The contract has not been audited. Testnet only.
