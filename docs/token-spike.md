# Vercel token spike

Can a Vercel function get a token bound to one exact payment, and is that token useless for any other payment? Emptyenv depends on it: the token is a transaction argument, so **everyone can read it on the ledger** once the payment is sent.

<!-- live-result -->
- **Live result, 2026-12-27:** custom audience `yes`, re-exchange `no`, token of 1334 bytes that lives 7200 seconds; the contract can read it. All facts: [token-spike-2026-12-27-12-38-39.json](token-spike-2026-12-27-12-38-39.json).
- **Conclusion:** OIDC is kept.
<!-- /live-result -->
- **Choice: OIDC tokens.** The [switch rule](#choice-and-switch-rule) says when to abandon it.
- Sources read on 2026-12-25: Vercel's documentation and the published source of [`@vercel/oidc` 6.0.8](https://www.npmjs.com/package/@vercel/oidc/v/6.0.8).

"No key" in this project means no key to the money. A small fee key stays on the server to pay network fees; it has no right over the money.

## Answers

| Question | What the documentation and source say | Field of the live report |
|---|---|---|
| (a) Custom audience, as a 32-byte hash in text | **Yes for a custom audience.** The [`audience` option](https://vercel.com/docs/oidc/api#use-a-custom-audience) exchanges the default token for one with that `aud`. No page states a limit on length or characters, and the package sends the string unchecked. A 64-character hexadecimal hash should work, but no source says so. | `customAudience` |
| (b) Token length in bytes | **Not documented.** | `platformToA.lengthBytes` |
| (c) Expiry | Function tokens [last two hours](https://vercel.com/docs/oidc/reference), and Vercel reuses one [for the first part of that time](https://vercel.com/docs/oidc/access-other-services). The lifetime of an *exchanged* token is not documented; the endpoint returns an `expiry` that the package reads. | `platformToA.lifetimeSeconds` |
| (d) Exchange a token for audience A again, for audience B | **Not answered.** See below. | `reexchange` |

Vercel's pages do not answer (c) for an exchanged token, nor (d). We measured both, and so did a third party.

### Measured by us

**Once, on one team, on 2026-12-27**, by the function in `spike/`: [the report](token-spike-2026-12-27-12-38-39.json), which holds no token, name or identifier.

| Question | Result |
|---|---|
| (a) Custom audience | the 64-character hash is kept as given, and the signature verifies with a 2048-bit RSA key |
| (b) Length | 1,334 bytes there; 1,306 in the payments of the [live site](testnet.md#live-site), read on the ledger. It depends on the names of the team and project. |
| (c) Expiry | the function's token lasts 7,200 seconds, and the exchanged one ends at the same time |
| (d) Exchanged again | refused by the three paths: status 401 directly, 400 without an audience, 400 for the default audience |

**What it does not prove:** that another team or plan gets the same answers, that Vercel will not change them, or that no other request works. The quota, the token of `vercel env pull` and the token of a build were not measured.

### Re-exchange: what the evidence shows

Neither Vercel's documentation nor the package's source settles it, which is why it was measured.

- The package posts `{ token, aud, jti? }` to `https://oidc.vercel.com/~token` with **no other credential** ([source](https://github.com/vercel/vercel/blob/main/packages/oidc/src/exchange-vercel-oidc-token.ts)). If the server accepts an exchanged token, anyone who reads one on the ledger can exchange it, from anywhere.
- The package does not check whether its input was already exchanged. Any refusal would come from the server, whose code is not public.
- The [changelog entry](https://vercel.com/changelog/custom-oidc-token-audiences) says a compromised provider cannot replay its token against another provider. That is the intent, and only true if re-exchange is refused; the entry does not mention re-exchange.
- The same entry says an exchanged token carries an `act` claim with the original token's audience and issue time, "providing an auditable delegation chain". A chain could mean that several exchanges are allowed.

### Measured by a third party

**These are not our measurements.** Kilo runs a service that uses the same exchange, and published [its results](https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md), from three runs on throwaway projects of its own Vercel team on 2026-11-25 and 26. We read them on 2026-12-26 and did not repeat them.

| What Kilo measured | What it means for a payment |
|---|---|
| Exchanging an exchanged token is refused: status 401, "Token has already been exchanged" | a token read on the ledger could not be turned into one for another payment |
| The exchanged token has the same `exp` as the function's token | it lives two hours at most, the [documented life](https://vercel.com/docs/oidc/reference) of a function token |
| In a burst, about 100 exchanges succeed, then 429; the quota refills within about 65 seconds. It is shared by the project or the team, not kept per deployment. Slower steady rates passed: 25 every 3 seconds, 50 every 8 seconds; how long they ran is not stated | each payment needs its own exchange, so a burst of more than about 100 payments may fail |
| A token from `vercel env pull` says `environment: development` and names the user, whether pulled for `preview`, `production` or `staging` | the contract would refuse it: a colleague who can only pull could not pay |
| `scope` equals `sub` for function, custom-environment and personal tokens | `scope` does not tell what kind of token it is. Kilo concludes that a build's token cannot be told from a function's; it does not report measuring a build's token |

Kilo and we agree on the two points that both measured: the direct exchange is refused with status 401, and the expiry is kept. Only we tried the two indirect paths, a 64-character hash as the audience, and a contract that reads the token. Only Kilo measured the quota and `vercel env pull`.

### Facts T2 needs

- **Issuer:** a token with a custom audience [always uses the team issuer](https://vercel.com/docs/oidc/api#use-a-custom-audience), `https://oidc.vercel.com/<team>`, even when the project uses the global one.
- **`act` is a nested object that has its own audience.** A parser that searches for the first `"aud"` can read the wrong one. Read top-level claims only, and test a token whose nested `aud` differs.
- **Algorithm:** the [OpenID configuration](https://oidc.vercel.com/.well-known/openid-configuration) lists RS256 only. The [global key set](https://oidc.vercel.com/.well-known/jwks) held two 2048-bit keys with exponent 65537 on 2026-12-25. On the same day the team address, `https://oidc.vercel.com/<team>/.well-known/jwks`, returned the same two keys for any team name, even a made-up one. The account of the live site trusts the keys published there, and accepted tokens of a real team on 2026-12-27.
- **Privacy:** the token holds the names and identifiers of the team and project, the environment, the deployment's identifier and the team's plan, and becomes public with the transaction.

## Get the live result

`spike/` is one Vercel function without dependencies. It exchanges its own token for A and for B, then tries to turn the A token into one for B by three paths: directly, through a token requested without an audience, and through one for the platform's default audience. Its report holds lengths, claim names, durations, statuses and yes/no answers. Before replying it searches the report for any 16-character piece of every token it saw, and fails instead of answering if it finds one. It logs nothing. An access key stops strangers from spending the exchange quota.

`npm run deploy` runs it as its first step: see [Deploy the site](deploy.md). It creates the project `emptyenv-token-spike` with a random access key, reads the report, and writes the facts to a new `docs/token-spike-<date>.json`. It repeats an `inconclusive` run twice, applies the [switch rule](#choice-and-switch-rule), and checks that the contract can read the token. If either check fails, it stops before any account or site exists, and stops again on every later run. `-- --measure-again` adds a result without replacing the earlier ones; one `yes` stays a stop.

If the reply is `no OIDC token`, check the OIDC setting in the project's *Settings → Security*, then run the command again.

### Read the report

| Field | Answers |
|---|---|
| `customAudience` | (a) `yes`: the token carries exactly the 64-character hash and its signature verifies |
| `platformToA.lengthBytes`, `segmentLengthsBytes` | (b) size of the token the contract would receive |
| `platformToA.lifetimeSeconds`, `sameExpiryAsSource` | (c) lifetime, and whether it is inherited from the function's token |
| `platformToA.issuerMatches` | whether the issuer is exactly `https://oidc.vercel.com/<team>`, without naming the team |
| `platformToA.timesAreIntegers`, `depth`, `hasEscapes` | whether the contract's small JSON reader accepts the claims |
| `reexchange` | (d) `yes`, `no` or `inconclusive` |
| `reexchangePaths` | (d) `accepted`, `refused` or `inconclusive` for each path, with every step |
| `actorAudience`, `nestedActor` in the last step of an accepted path | if (d) is `yes`: whether the token still shows that it came from another exchanged token |

- **`yes`**: at least one path ended with a valid token for B.
- **`no`**: all three paths were refused with a client error, each refused again after five seconds (a token can be refused only for being too fresh), while the function's own token was accepted for the same B. It covers these three paths, not every request imaginable.
- **`inconclusive`**: anything else, such as a rate limit, a server or network error, or an unexpected answer on a single path. The command runs it three times, and never reads it as `no`.

## Choice and switch rule

**OIDC tokens, final since the result of 2026-12-27.** They need no extra service, and the contract itself can check the project and environment.

- `reexchange` is `no`: keep OIDC.
- `reexchange` is `yes`: **fall back to [Vercel KMS](https://vercel.com/docs/kms) with a P-256 key (`ES256`)**, with the cap in the contract. One published token would otherwise authorize any later payment within the rules until it expires.
- `inconclusive` after several runs: treat it as `yes`.

KMS with `ES256` avoids the problem because the ledger then shows a signature over one call, not a token that Vercel would exchange. It has costs:

- KMS is in [beta](https://vercel.com/docs/kms), and each signature is billed.
- The project and environment are checked by a [KMS project grant](https://vercel.com/docs/kms/concepts/project-grants), no longer by the contract. The chain only proves that the KMS key signed.
- The documentation lists `ES256` without naming its curve; `ES256` means P-256 in [RFC 7518](https://www.rfc-editor.org/rfc/rfc7518#section-3.4). Signing with it is untested.
- A thief with a function token could sign payments for later, valid for months, and the contract could not see it. [What the owner would have to do](architecture.md#a-signature-over-the-call-hash-es256).

**A second route, documented and untested:** KMS also signs `RS256` tokens with a `kid`, `nbf`, `exp` and claims imposed by the grant, so the present contract might read one unchanged. Vercel does not document the size of the RSA key, the exact `iss`, whether `aud` is kept as given, or the limits. A thief with a function token could prepare payments here too, but the contract refuses a token while it has more than 24 hours left. [What it needs and what it changes](architecture.md#a-token-signed-by-kms-rs256-documented-untested). It does not change when to leave OIDC, only what could replace it. Before any choice, sign one such token and check it against the contract.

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

T2 built this: see [architecture](architecture.md) and the [contract interface](api.md). Outside the contract, a switch reaches further: see [switching to Vercel KMS](architecture.md#switching-to-vercel-kms).

The contract and SDK were built against a local test issuer, before the live result. The tests and the local demos still use it, and must say so.

## Toolchain check

| soroban-sdk | With stellar CLI 28.1.0 |
|---|---|
| 28.0.0 | builds, deploys and answers on testnet (protocol 30) |
| 29.0.1 | builds; not deployed |
| 30.1.0 | refused: "requires stellar-cli v30.0.0+" |

Checked on 2026-12-25 with a one-function contract and a throwaway key: [contract](https://stellar.expert/explorer/testnet/contract/CDGWC4P7CJYYF6QVIG3R4XKVI2QQA2OGNCIHV2ZJJQLUMKNFNDW4HRD7), [deployment](https://stellar.expert/explorer/testnet/tx/e8b2821d6285135d21559781d129bc13033149e65e5086bcd350ec01c6054757), [call](https://stellar.expert/explorer/testnet/tx/c7edc5ddcef927549641008bc223b44e5c3cc0a9ba740ae8d10f8763a0ced0fb). The project uses soroban-sdk 28.
