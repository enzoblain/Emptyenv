# Submission text

This text says the same as the [README](../README.md): change both together. The tagline goes in the DoraHacks tagline field; the description starts under the line.

**Tagline, ready to paste:** Pay on Stellar from your Vercel app with no key to the money on the server, only a small fee key.

**The text to paste starts here.**

---

## Emptyenv

**Pay on Stellar from your Vercel app, within a daily cap and an allow list, with no key to the money on the server.** A small fee key stays there: it pays network fees and has no right over the money.

Live site: https://emptyenv-demo.vercel.app

Repository: https://github.com/enzoblain/Emptyenv

**Live proof,** from the site on Vercel, 2026-12-27, with tokens signed by Vercel:

- It paid 1 test USDC: https://stellar.expert/explorer/testnet/tx/8a1f367ea1a39e6c70e4977a2f3717761b02f51b318fe90afe53529d1d77e56d
- The same payment, copied and sent again, was refused (8 `Replayed`): https://stellar.expert/explorer/testnet/tx/18fb9e932af357ba986cf5c55063ec2be7fdfc87342e588b2b485abe042d0436
- A payment asked by a preview deployment of the site was refused (18 `WrongEnvironment`): https://stellar.expert/explorer/testnet/tx/cd48dda87d9f620a75ca8dfd2dfce8b47f38687cc69b85ecd2c61e6d8af21491

**Status:** Stellar testnet only, not audited.

**Measured on Vercel:** a payment publishes its token on the ledger, so Vercel must refuse to exchange that token for a new one. It refused, by the three paths we tried, once, on one team, on 2026-12-27: https://github.com/enzoblain/Emptyenv/blob/main/docs/token-spike.md#measured-by-us. Kilo, a third party, saw the direct path refused too, on its own team in November: https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md. Vercel does not document it, so it could change: the fallback is then Vercel KMS, which is not built.

### Problem

**For whom:** a Vercel app that by itself pays recipients known in advance: contractors, partners, its own treasury. If the account's secret key is in an environment variable, whoever reads it once can send the money anywhere.

- **Official guides show the habit.** Stellar's x402 quickstart reads the payer's key from `.env`, for testnet hot wallets only (https://developers.stellar.org/docs/build/agentic-payments/x402/quickstart-guide). The Stellar Disbursement Platform pays out with `DISTRIBUTION_SEED` (https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/configuring-sdp). Neither runs on Vercel by default, and we have not tried Emptyenv with either.
- **Environment variables get stolen.** In April 2026 an attacker decrypted variables not marked "sensitive" of some Vercel customers (https://vercel.com/kb/bulletin/vercel-april-2026-security-incident). In November 2026 CloudSEK reported over 50,000 credentials stolen through the React2Shell flaw (https://www.cloudsek.com/blog/react2keys-react2shell-ai-powered-credential-theft). Neither names a Stellar key, and code running in production can pay within the rules.
- **Public code does it.** Of 1,500 random results of a search for "stellar" or "soroban", 133 ask for a Stellar secret key in a variable. An AI agent read 50 matches of an earlier run, unchecked by a person: 6 were clearly a server that pays.

**The evidence of demand is weak:** no user yet, and no direct request found. Method, sources and limits: https://github.com/enzoblain/Emptyenv/blob/main/docs/problem.md

### Solution

The money sits in a smart account, a Soroban contract. For each payment the server asks Vercel for an identity token whose audience is the hash of that exact call. The contract applies its rules (daily cap, allowed recipients, a pause that the owner controls with a passkey), then verifies the RSA signature, the project, the `production` environment and the hash.

The user first creates the account with its cap, recipients and passkey, sends it money, sets a separate fee key and moves the code to the SDK's `pay`. Then one line changes: the payer becomes `vercelSigner({ account })` instead of `Keypair.fromSecret(...)`.

### Why Stellar

- **An account can check a token instead of a signature:** `__check_auth` is our own code, which verifies the RSA signature of the token.
- **Authorizing a payment and paying its fee are separate,** so the fee key has no right over the money.
- **Each authorization works once:** the network consumes its nonce. A whole payment, RSA check included, cost 0.0025 XLM on testnet with a real Vercel token, and 0.0150 the first time (https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md#cost).

### Demo

The live site, on Vercel: https://emptyenv-demo.vercel.app. Press its buttons: it pays, then attacks its own account. What one visit gave: https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md#a-visit-to-the-live-site

[Recorded run of the local site](https://github.com/enzoblain/Emptyenv/blob/main/docs/images/demo-site.webp) (animated screens with captions, 56 seconds, waits shortened): a payment, then the refusals. It is not a run on Vercel: a local test issuer plays it. Its account and transactions: https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md#the-recording

On your computer, with test tokens, Node 24 or later, no key or account needed:

```bash
git clone https://github.com/enzoblain/Emptyenv.git && cd Emptyenv
npm run demo    # pays, then attacks the account, on testnet
npm run site    # the same on a page, at http://localhost:3219
```

### Criteria and proof

| Criterion | What we show | Proof |
|---|---|---|
| Working product | Live: a payment from the account, asked by the site on Vercel | https://stellar.expert/explorer/testnet/tx/8a1f367ea1a39e6c70e4977a2f3717761b02f51b318fe90afe53529d1d77e56d |
| Working product | Live: a real preview deployment refused | https://stellar.expert/explorer/testnet/tx/cd48dda87d9f620a75ca8dfd2dfce8b47f38687cc69b85ecd2c61e6d8af21491 (18 `WrongEnvironment`) |
| Working product | Live: a replay refused, and a payment without a token refused | https://stellar.expert/explorer/testnet/tx/18fb9e932af357ba986cf5c55063ec2be7fdfc87342e588b2b485abe042d0436 (8 `Replayed`) and https://stellar.expert/explorer/testnet/tx/8a46fd74cd86abc999c21798c20bbc1cf0e671cbe29dd7c30107c54528805b5b (10 `MalformedToken`) |
| Working product | Test issuer: a preview's token refused, the same call with a token that names the production environment paid | https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e and https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a |
| Innovation | A server's deployment identity (project, production and not preview) as the signature of a payment, with the payment rules in the contract | https://github.com/enzoblain/Emptyenv/tree/main/soroban/src/verifier |
| Market fit | For Vercel apps that pay recipients known in advance. Sourced facts on keys in environment variables; evidence of demand is weak, and we say so | https://github.com/enzoblain/Emptyenv/blob/main/docs/problem.md |
| Code quality | Contract, SDK, command and site tests in CI; the deployed code is rebuilt and compared byte for byte | https://github.com/enzoblain/Emptyenv/blob/main/.github/workflows/ci.yml |

Live transactions are from 2026-12-27, on the account `CAYTSQRUJ4YWFZGDCH7OQEXPDVD4YY2KKJNIEWMQZ6GMRONGD4U53GD6` (https://stellar.expert/explorer/testnet/contract/CAYTSQRUJ4YWFZGDCH7OQEXPDVD4YY2KKJNIEWMQZ6GMRONGD4U53GD6); the others are from 2026-12-25, with a local test issuer. For a refusal the explorer only says "Failed"; the reason is in https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md, and `npm run demo` prints it for its own run. Explorer links work until testnet is reset. Account contract of one full demo run: `CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO` (https://stellar.expert/explorer/testnet/contract/CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO).

### Similar projects

Tying an identity token to one call is not new. What we add: the chain checks which deployment asks for which call, and applies the payment rules.

| | Who holds the key | What the chain verifies | Cap and recipients on chain |
|---|---|---|---|
| **Emptyenv** | Vercel (its token key); only a fee key is on the server | Vercel's signature, project, environment, exact call | both |
| **Vercel KMS** (beta) | Vercel | that key's signature | not found |
| **Vercel OIDC + AWS KMS**, not tested by us | AWS | that key's signature | not found |
| **OpenZeppelin smart accounts** | the signers you choose | their signatures and the account's rules | cap; recipients in a release candidate |
| **OpenZeppelin Relayer** | a keystore file, a cloud KMS or Turnkey | that key's signature | not found |
| **Crossmint wallets** | the signer you choose | that signer | offered on Stellar; Crossmint says its rules are enforced on chain, without naming Stellar |
| **LetMeIn** (same hackathon) | the user (passkey), Google for recovery | the passkey, or Google's token for one action | cap on the Google login; recipients not found |
| **Nilkey** | GitHub (its token key) | GitHub's signature, repository, workflow, exact call | allowed calls, for contract upgrades; cap not found |

The source of each cell, read on 2026-12-26: https://github.com/enzoblain/Emptyenv/blob/main/docs/comparison.md. **Nilkey** also has a public site and testnet runs with real tokens, for another use: upgrading contracts from GitHub.

**Why not a KMS key plus an OpenZeppelin account?** It is a sound choice: no token is published, no RSA is written by hand, and the account can hold the cap. But then Vercel or AWS checks the project and environment, not the chain. We have not tried it. Vercel KMS is also our fallback, not built.

### Limits

- Each new recipient needs the owner's passkey: not for paying unknown customers.
- Whoever can deploy to production can pay within the rules; so can malicious code there, or a stolen function token. Trust the build and its dependencies too: we know of no way to tell its token from a function's.
- `vercel env pull` should not be enough to pay: Kilo, a third party, measured on 2026-11-25 that pulled tokens say `environment: development`, which the contract refuses (https://github.com/Kilo-Org/cloud/blob/a8690df29ede2da822b1742dac28585fcc813408/services/sts/proof/vercel-exchange/README.md). We have not measured it.
- A stolen function token works until it expires, also after `resume`: stay paused until tokens issued before the theft have expired. They live two hours, as documented and as we measured, and a token exchanged from one keeps its expiry.
- A payment token stolen before use only allows the exact payment it was made for, once.
- A burst of more than about 100 payments may fail: each needs an exchange, and Kilo got about 100, then errors until the quota refilled, within about 65 seconds. We have not measured it.
- Vercel is trusted: whoever holds its signing key can pay within the rules. If Vercel changes its key, payments stop until the owner adds the new one and its delay (1 hour to 30 days) passes.
- A stolen passkey can withdraw everything. A lost one cannot be recovered.
- A stolen fee key spends its own XLM and blocks payments, not the account's money.
- The cap follows UTC days: up to twice the cap can leave around midnight.
- Each payment publishes on the ledger the names and Vercel identifiers of the team and project, the environment, the deployment and the plan of the team.
- The RSA verification is written by hand and has not been audited: Soroban has no host function for it. It is tested with 275 official vectors, from Wycheproof and NIST: https://github.com/enzoblain/Emptyenv/blob/main/soroban/testdata/README.md
- Vercel only, testnet only, no audit.

### Unfinished

The package on npm; the quota, build and `vercel env pull` tokens measured by us; an audit before real money.
