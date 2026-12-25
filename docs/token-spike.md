# Vercel token spike

Can a Vercel function get a token bound to one exact payment, and is that token useless for any other payment? Emptyenv depends on it: the token is a transaction argument, so **everyone can read it on the ledger** once the payment is sent.

- **Live result: pending.** No Vercel account exists yet, so nothing here was measured on Vercel (roadmap task T1b).
- **Provisional choice: OIDC tokens.** The [switch rule](#choice-and-switch-rule) says when to abandon it.
- Sources read on 2026-12-25: Vercel's documentation and the published source of [`@vercel/oidc` 6.0.8](https://www.npmjs.com/package/@vercel/oidc/v/6.0.8).

"No key" in this project means no key to the money. A small fee key stays on the server to pay network fees; it has no right over the money.

## Answers

| Question | What the documentation and source say | Live result |
|---|---|---|
| (a) Custom audience, as a 32-byte hash in text | **Yes for a custom audience.** The [`audience` option](https://vercel.com/docs/oidc/api#use-a-custom-audience) exchanges the default token for one with that `aud`. No page states a limit on length or characters, and the package sends the string unchecked. A 64-character hexadecimal hash should work, but no source says so. | **pending** |
| (b) Token length in bytes | **Not documented.** | **pending** |
| (c) Expiry | Function tokens [last two hours](https://vercel.com/docs/oidc/reference), and Vercel reuses one [for the first part of that time](https://vercel.com/docs/oidc/access-other-services). The lifetime of an *exchanged* token is not documented; the endpoint returns an `expiry` that the package reads. | **pending** |
| (d) Exchange a token for audience A again, for audience B | **Not answered.** See below. | **pending** |

### Re-exchange: what the evidence shows

Neither the documentation nor the source settles it.

- The package posts `{ token, aud, jti? }` to `https://oidc.vercel.com/~token` with **no other credential** ([source](https://github.com/vercel/vercel/blob/main/packages/oidc/src/exchange-vercel-oidc-token.ts)). If the server accepts an exchanged token, anyone who reads one on the ledger can exchange it, from anywhere.
- The package does not check whether its input was already exchanged. Any refusal would come from the server, whose code is not public.
- The [changelog entry](https://vercel.com/changelog/custom-oidc-token-audiences) says a compromised provider cannot replay its token against another provider. That is the intent, and only true if re-exchange is refused; the entry does not mention re-exchange.
- The same entry says an exchanged token carries an `act` claim with the original token's audience and issue time, "providing an auditable delegation chain". A chain could mean that several exchanges are allowed.

### Facts T2 needs

- **Issuer:** a token with a custom audience [always uses the team issuer](https://vercel.com/docs/oidc/api#use-a-custom-audience), `https://oidc.vercel.com/<team>`, even when the project uses the global one.
- **`act` is a nested object that has its own audience.** A parser that searches for the first `"aud"` can read the wrong one. Read top-level claims only, and test a token whose nested `aud` differs.
- **Algorithm:** the [OpenID configuration](https://oidc.vercel.com/.well-known/openid-configuration) lists RS256 only. The [global key set](https://oidc.vercel.com/.well-known/jwks) held two 2048-bit keys with exponent 65537 on 2026-12-25. On the same day the team address, `https://oidc.vercel.com/<team>/.well-known/jwks`, returned the same two keys for any team name, even a made-up one. That a real team's tokens are signed by them is unverified.
- **Privacy:** the token names the team, project, environment and deployment, and becomes public with the transaction.

## Get the live result

`spike/` is one Vercel function without dependencies. It exchanges its own token for A and for B, then tries to turn the A token into one for B by three paths: directly, through a token requested without an audience, and through one for the platform's default audience. Its report holds lengths, claim names, durations, statuses and yes/no answers. Before replying it searches the report for any 16-character piece of every token it saw, and fails instead of answering if it finds one. It logs nothing. An access key stops strangers from spending the exchange quota.

You need a free Vercel account and Node 24. Run these from the repository root, in one terminal.

1. Sign in and create the project. Accept the defaults, name it `emptyenv-token-spike`, and answer **no** if asked to connect the Git repository.

   ```bash
   cd spike
   ```
   ```bash
   npx vercel@latest login
   ```
   ```bash
   npx vercel@latest link
   ```

2. Create the access key and store it in the project. It is not displayed.

   ```bash
   export SPIKE_ACCESS_KEY="$(openssl rand -hex 32)"
   ```
   ```bash
   printf '%s' "$SPIKE_ACCESS_KEY" | npx vercel@latest env add SPIKE_ACCESS_KEY production
   ```

3. Deploy. Production is needed because other deployments sit behind Vercel's sign-in page by default.

   ```bash
   npx vercel@latest deploy --prod
   ```

4. Read the report, which can take from a few seconds to about three minutes, with the production domain that the previous command printed (`https://<project>.vercel.app`, not the long deployment URL).

   ```bash
   curl -s -H "Authorization: Bearer $SPIKE_ACCESS_KEY" https://<project>.vercel.app/api/token-spike
   ```

5. Copy the report into this file, then remove the project.

   ```bash
   npx vercel@latest remove emptyenv-token-spike
   ```

If the reply is `no OIDC token`, check the OIDC setting in the project's *Settings → Security*, then deploy again.

### Read the report

| Field | Answers |
|---|---|
| `customAudience` | (a) `yes`: the token carries exactly the 64-character hash and its signature verifies |
| `platformToA.lengthBytes`, `segmentLengthsBytes` | (b) size of the token the contract would receive |
| `platformToA.lifetimeSeconds`, `sameExpiryAsSource` | (c) lifetime, and whether it is inherited from the function's token |
| `reexchange` | (d) `yes`, `no` or `inconclusive` |
| `reexchangePaths` | (d) `accepted`, `refused` or `inconclusive` for each path, with every step |
| `actorAudience`, `nestedActor` in the last step of an accepted path | if (d) is `yes`: whether the token still shows that it came from another exchanged token |

- **`yes`**: at least one path ended with a valid token for B.
- **`no`**: all three paths were refused with a client error, each refused again after five seconds (a token can be refused only for being too fresh), while the function's own token was accepted for the same B. It covers these three paths, not every request imaginable.
- **`inconclusive`**: anything else, such as a rate limit, a server or network error, or an unexpected answer on a single path. Run it again, and never read it as `no`.

## Choice and switch rule

**Provisional: OIDC tokens.** They need no extra service, and the contract itself can check the project and environment.

- `reexchange` is `no`: keep OIDC.
- `reexchange` is `yes`: **fall back to [Vercel KMS](https://vercel.com/docs/kms) with a P-256 key (`ES256`)**, with the cap in the contract. One published token would otherwise authorize any later payment within the rules until it expires.
- `inconclusive` after several runs: treat it as `yes`.

KMS avoids the problem because the ledger then shows a signature over one call, not a token that Vercel would exchange. It has costs:

- KMS is in [beta](https://vercel.com/docs/kms), and each signature is billed.
- The project and environment are checked by a [KMS project grant](https://vercel.com/docs/kms/concepts/project-grants), no longer by the contract. The chain only proves that the KMS key signed.
- The documentation lists the `ES*` family without naming curves; `ES256` means P-256 in [RFC 7518](https://www.rfc-editor.org/rfc/rfc7518#section-3.4). Signing with it is untested.

If re-exchange works but no accepted path ends with `actorAudience: platform`, the contract could instead accept only tokens whose `act.aud` is the platform's default audience. A path through the default audience may defeat this. It is an untested idea that relies on one changelog entry, and not a replacement for the rule above.

## What this requires of T2

Keep the signature check behind one small interface, so that switching replaces one module and its tests:

```rust
/// Proves that the configured Vercel project authorized exactly this call.
trait CallVerifier {
    /// Returns when the proof expires, or an error if it is not valid for `call_hash`.
    fn verify(env: &Env, call_hash: &BytesN<32>, proof: &Bytes) -> Result<u64, Error>;
}
```

- **Behind it:** proof format, algorithm, trusted keys and their rotation, issuer, project and environment.
- **Outside it, unchanged by a switch:** building `call_hash`, replay protection, caps, allow list, kill switch.
- `call_hash` covers the network, account, function, arguments and a single-use value. The contract computes it and never takes it from the caller.
- The caps and allow list never rely on a claim, so they hold even if the verifier is wrong.
- A KMS verifier would use `secp256r1_verify`, which rejects signatures whose `s` is not in low form: the SDK has to normalize it.

T2 built this: see [architecture](architecture.md) and the [contract interface](api.md).

Until T1b, the contract and SDK are built against a local test issuer. Tests, docs and demos must say so.

## Toolchain check

| soroban-sdk | With stellar CLI 28.1.0 |
|---|---|
| 28.0.0 | builds, deploys and answers on testnet (protocol 30) |
| 29.0.1 | builds; not deployed |
| 30.1.0 | refused: "requires stellar-cli v30.0.0+" |

Checked on 2026-12-25 with a one-function contract and a throwaway key: [contract](https://stellar.expert/explorer/testnet/contract/CDGWC4P7CJYYF6QVIG3R4XKVI2QQA2OGNCIHV2ZJJQLUMKNFNDW4HRD7), [deployment](https://stellar.expert/explorer/testnet/tx/e8b2821d6285135d21559781d129bc13033149e65e5086bcd350ec01c6054757), [call](https://stellar.expert/explorer/testnet/tx/c7edc5ddcef927549641008bc223b44e5c3cc0a9ba740ae8d10f8763a0ced0fb). The project uses soroban-sdk 28.
