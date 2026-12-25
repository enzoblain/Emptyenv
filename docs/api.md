# Account contract interface

What a client needs to pay from an Emptyenv account and to manage it. Source: [`soroban/`](../soroban/src/lib.rs). Reasons and limits: [architecture](architecture.md). Real transactions: [testnet](testnet.md). TypeScript client that does all of this: [SDK](sdk.md).

"No key" means no key to the money. The server keeps a small fee key that submits transactions and pays their fees; the contract gives it no right.

## Pay

A payment is a plain call to the token contract, `transfer(account, recipient, amount)`. The token asks the account for authorization, and the account checks the proof in its `SorobanAuthorizationEntry`. No function of the account is called directly.

1. Simulate `transfer` without a signature. The simulation returns the entry to authorize, with a random `nonce`.
2. Set `signatureExpirationLedger`. Keep it short, for example 60 ledgers (about five minutes).
3. Compute the [signature payload](#signature-payload), then the [call hash](#call-hash).
4. Ask Vercel for a token whose audience is the call hash in lowercase hexadecimal (64 characters).
5. Put the [proof](#proof) in the entry's `signature`.
6. **Simulate again with the signed entry**: the first simulation did not run the account, so its footprint is incomplete. Then sign the transaction with the fee key and send it.

The entry must hold exactly one call and no sub-invocation. One transaction can carry several entries, each with its own token.

**Retry with care.** Until `signatureExpirationLedger`, anyone who saw a signed entry can still submit it, even if its first transaction failed. Retry with the same entry, or wait for that ledger to pass before authorizing a new one; otherwise the recipient can be paid twice.

### Signature payload

The standard Soroban value, `sha256` of the XDR of `HashIdPreimage::SorobanAuthorization`:

| Field | Value |
|---|---|
| `networkId` | `sha256(network passphrase)` |
| `nonce` | the entry's nonce |
| `signatureExpirationLedger` | the entry's expiration ledger |
| `invocation` | the entry's `rootInvocation` |

If the entry uses the newer `SorobanCredentials::AddressV2`, the payload is that of `SorobanAuthorizationWithAddress`. The contract uses whatever payload the host gives it; both kinds were [tested on testnet](testnet.md#sdk-and-command).

### Call hash

`callHash = sha256(preimage)`. The preimage is these parts one after another, with no separator or length added:

| # | Bytes | Content |
|---|---|---|
| 1 | 16 | ASCII `emptyenv:call:v1` |
| 2 | 32 | network id: `sha256(network passphrase)` |
| 3 | 32 | signature payload; this is what makes the hash single-use |
| 4 | 40 | XDR of `ScVal::Address(account)` |
| 5 | 40 | XDR of `ScVal::Address(called contract)` |
| 6 | variable | XDR of `ScVal::Symbol(function name)` |
| 7 | variable | XDR of `ScVal::Vec(Some(arguments))` |

Parts 4 to 7 are complete `ScVal` encodings, including the 4-byte type. In JavaScript: `xdr.ScVal.scvVec(args).toXDR()`.

[`contracts/call-hash.json`](../contracts/call-hash.json) holds complete examples, with every preimage. They were computed with `@stellar/stellar-sdk` and are checked by the contract's tests; the SDK must test against them too.

### Proof

The entry's `signature` is one of:

| Proof | `ScVal` |
|---|---|
| Server | `Vec[Symbol("Server"), Bytes(token)]`, the compact JWT as ASCII bytes |
| Owner | `Vec[Symbol("Owner"), Map{authenticator_data: Bytes, client_data: Bytes, signature: Bytes(64)}]`, keys in this order |

**Server token**, at most 4096 bytes:

- Header: `alg` is `RS256`, `kid` is a registered key, no `crit`.
- Claims: `iss` and `project_id` equal the configured values, `environment` is `production`, `aud` is the call hash as a string (not an array), `exp` and `nbf` are integers.
- Time: `exp` is later than the ledger's timestamp by at most 24 hours; `nbf` is at most 60 seconds ahead of it, because ledger time runs a few seconds late.
- The JSON must be valid, with at most 48 top-level names and 8 levels. A repeated top-level name, a name with an escape, or an escape in a claim listed above is refused.

**Owner assertion**, from `navigator.credentials.get()`:

- `challenge`: the 32 bytes of the call hash. `userVerification`: `"required"`.
- `client_data` is `clientDataJSON`, at most 1024 bytes.
- `signature` is `r || s`. The browser returns DER: convert it, and replace `s` by `n - s` if it is greater than `n / 2`, or the host refuses it.

The owner can authorize any single contract call, with no cap, recipient or pause check. This is also how the owner withdraws.

## Deploy

`__constructor` runs inside the deployment transaction, once.

| Argument | Type | Meaning |
|---|---|---|
| `owner` | `BytesN<65>` | passkey public key, uncompressed (`04 \|\| x \|\| y`) |
| `token` | `Address` | the only token the server can pay with |
| `daily_cap` | `i128` | most the server can pay per UTC day, in the token's smallest unit |
| `recipients` | `Vec<Address>` | addresses the server can pay |
| `verifier` | `VerifierConfig` | see below |

`VerifierConfig` is a map: `issuer: String` (exact `iss`), `key_delay: u64` (seconds, 3600 to 2592000), `keys: Vec<SigningKey>` (at least one, active at once), `project_id: String`. `SigningKey` is `{kid: String, modulus: BytesN<256>}`; the modulus is the `n` of the issuer's key set, and the exponent is always 65537.

The issuer, project, token, owner and key delay cannot be changed later.

**Before funding an account**, read `rules()`, `identity()` and `signing_key(kid)`, and simulate one owner action with the real passkey. The constructor cannot tell whether someone holds the owner key, and with a wrong one the funds can only leave as server payments.

## Functions

Owner functions require an entry for the account itself: `contract` is the account, and the proof is `Owner`.

| Function | Who | Effect |
|---|---|---|
| `set_daily_cap(daily_cap: i128)` | owner | new cap; what was paid today still counts; `0` stops payments |
| `set_recipient(recipient: Address, allowed: bool)` | owner | allows or removes a recipient |
| `set_paused(paused: bool)` | owner | kill switch for server payments |
| `add_key(key: SigningKey) -> u64` | owner | trusts a key after the delay; returns the activation time |
| `remove_key(kid: String)` | owner | stops trusting a key at once, even one still waiting |
| `rules() -> Rules` | anyone | `daily_cap`, `owner`, `paused`, `spent_today`, `token` |
| `is_recipient(recipient: Address) -> bool` | anyone | whether the server can pay it |
| `signing_key(kid: String) -> Option<TrustedKey>` | anyone | `active_at`, `modulus` |
| `identity() -> (String, String)` | anyone | issuer and project |

To replace a key under the same `kid`, remove it first; the new one waits for the full delay.

Events, all with snake-case names as first topic: `cap_changed`, `recipient_changed`, `pause_changed`, `key_added`, `key_removed`. Payments emit the token's own `transfer` event.

## Errors

The first failing check decides, in this order: single call (2), rules (1, 3 to 7), token header (10 to 13), signature (14), claims (10, 15 to 21), replay (8).

| Code | Name | Meaning |
|---|---|---|
| 1 | `Paused` | the kill switch is on |
| 2 | `UnsupportedContext` | not exactly one contract call |
| 3 | `CallNotAllowed` | not `transfer` on the configured token |
| 4 | `BadArguments` | not `(this account, address, i128)`; a multiplexed recipient is refused |
| 5 | `BadAmount` | zero or negative |
| 6 | `UnknownRecipient` | not on the allow list |
| 7 | `OverCap` | more than what is left today |
| 8 | `Replayed` | this authorization was already used |
| 10 | `MalformedToken` | not a strict JWT, or a claim is missing, repeated or of the wrong type |
| 11 | `WrongAlgorithm` | not RS256 |
| 12 | `UnknownKey` | `kid` not registered |
| 13 | `KeyNotActive` | the key's delay has not passed |
| 14 | `BadSignature` | wrong RSA signature or padding |
| 15 | `WrongIssuer` | |
| 16 | `WrongAudience` | the token was issued for another call |
| 17 | `WrongProject` | |
| 18 | `WrongEnvironment` | not production |
| 19 | `Expired` | |
| 20 | `NotYetValid` | `nbf` more than 60 seconds ahead |
| 21 | `LifetimeTooLong` | expires in more than 24 hours |
| 30 | `BadOwnerProof` | the assertion is not for this call, or the user was not verified |
| 31 | `BadConfig` | invalid constructor or owner argument |
| 32 | `KeyExists` | `kid` already registered |
| 33 | `NoSuchKey` | `kid` not registered |

**Where to read the code.** When an authorization is refused, the simulation or transaction only reports `Error(Auth, InvalidAction)`. The code is in the diagnostic events: the one whose data is `["failed account authentication with error", account, Error(Contract, #code)]`. Codes 31 to 33 of owner functions are returned normally. A wrong passkey signature is a host crypto error without a contract code.

Diagnostic events also contain the whole token. Do not log them.
