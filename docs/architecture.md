# Architecture

The account contract, the [SDK and the account command](sdk.md) and the [demo site](demo-site.md) are built and tested on testnet. The site is not deployed yet: see the [roadmap](roadmap.md).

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

Until [the live site](deploy.md) runs, the issuer is a **local test issuer**. The contract has never seen a token signed by Vercel.

## Who can do what

| Holder | Can | Cannot |
|---|---|---|
| Fee key, on the server | submit transactions and pay their fees | move the account's money or change its rules |
| Production function of the project | pay allowed recipients in one token, under the daily cap | change a rule, call anything else |
| Owner's passkey | everything, including withdrawing | |
| Anyone who reads a used token on the ledger | nothing with that token, unless Vercel exchanges it for another audience ([open question](token-spike.md#re-exchange-what-the-evidence-shows)) | |

## Modules of the contract

| File | Role |
|---|---|
| [`lib.rs`](../soroban/src/lib.rs) | authorization, call hash, rules, replay |
| [`verifier/mod.rs`](../soroban/src/verifier/mod.rs) | `CallVerifier`, the only thing the rest knows about the server's proof |
| [`verifier/token.rs`](../soroban/src/verifier/token.rs) | JWT and claims, trusted keys and their delay |
| [`verifier/rsa.rs`](../soroban/src/verifier/rsa.rs) | RSA PKCS#1 v1.5 with SHA-256 |
| [`owner.rs`](../soroban/src/owner.rs) | passkey assertion |
| [`json.rs`](../soroban/src/json.rs), [`base64url.rs`](../soroban/src/base64url.rs) | strict readers used by both proofs |

Switching to another mechanism replaces `verifier/token.rs`, `verifier/rsa.rs`, their tests, the constructor's `verifier` argument, and errors 10 to 21.

## Modules of the clients

| File | Role |
|---|---|
| [`sdk/src/signer.ts`](../sdk/src/signer.ts) | `vercelSigner`, used where stellar-sdk takes a `Keypair` |
| [`sdk/src/call-hash.ts`](../sdk/src/call-hash.ts) | call hash, checked against [`contracts/call-hash.json`](../contracts/call-hash.json) |
| [`sdk/src/proof.ts`](../sdk/src/proof.ts), [`token-source.ts`](../sdk/src/token-source.ts) | the only two files that know the proof is a Vercel token |
| [`sdk/src/authorized-call.ts`](../sdk/src/authorized-call.ts) | one authorization: second simulation, sending, retries, what was used |
| [`sdk/src/testing.ts`](../sdk/src/testing.ts) | local test issuer, a separate entry point |
| [`cli/src/account.ts`](../cli/src/account.ts) | deployment, checks and owner actions |
| [`cli/src/passkey.ts`](../cli/src/passkey.ts) | local page where the owner uses a passkey |
| [`scripts/demo/scenario.ts`](../scripts/demo/scenario.ts) | one-command demo: every case, in order |
| [`scripts/demo/ledger.ts`](../scripts/demo/ledger.ts) | sends refused calls on purpose, which the SDK never does |
| [`scripts/demo/proofs.ts`](../scripts/demo/proofs.ts) | forged and malformed proofs; the site uses both files too |
| [`demo/lib/server/`](../demo/lib/server) | server of the [demo site](demo-site.md): payment, attacks, limits, safe errors |
| [`demo/local/`](../demo/local) | runs the site on a computer, with a new account and the test issuer |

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
| Storage expires | A payment renews the instance, recipient and key it uses for 90 days. An expired one is archived, never forgotten: the next transaction restores it, with its values. |

The contract does not renew its own code: that costs tens of XLM and would fall on one payment. Anyone can do it with [`stellar contract extend`](testnet.md#keep-it-alive); archived code is restored by the next transaction, whose sender pays for it.

## Limits

- **Malicious code in the production function**, or a stolen function token, can pay within the rules.
- **The cap follows UTC days.** Around midnight, up to twice the cap can leave in a short time.
- **The owner's passkey is the only way to recover.** If it is lost, funds can only leave as server payments. Use a synced passkey.
- **The key delay protects against a wrong key, not a stolen passkey**, which can withdraw at once.
- **Vercel changing its keys** with less notice than the delay stops payments until the new key is active. The owner can still withdraw.
- **Renaming the Vercel team** may change the issuer. The account must then be replaced.
- The contract has not been audited. Testnet only.
