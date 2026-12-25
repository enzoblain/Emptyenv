# Submission text

**Internal note, not to be pasted:** this text says the same as the [README](../README.md): change both together. The tagline below goes in the DoraHacks tagline field; the description to paste starts under the line.

**Tagline, ready to paste:** Pay on Stellar from your Vercel app with no key to the money on the server.

**End of the internal note. The text to paste starts here.**

---

## Emptyenv

**Pay on Stellar from your Vercel app with no key to the money on the server: the only key left there is a small fee key that pays network fees and has no right over the money.**

Repository: https://github.com/enzoblain/Emptyenv

**Status:** Stellar testnet only, not audited. **Nothing has run on Vercel yet:** every identity token so far comes from a local test issuer that plays Vercel, and the site is not online. One open question decides the design: would Vercel exchange a token already published on the ledger for a new one? If it would, OIDC tokens are replaced by Vercel KMS.

### Problem

When an app that pays from its server keeps the account's secret key in an environment variable, whoever reads it once can send the money anywhere, from anywhere, and no rule on the account stops them.

Of 1,500 public repositories drawn at random from those matching a search for "stellar" or "soroban", 133 ask for a Stellar secret key in an environment variable, not necessarily the key of an app that pays. An AI agent read 50 matches of an earlier run from short masked excerpts, with no human check: 6 were clearly a server that spends or releases money, 24 another server or service, 12 deployment, tests, tools or examples, and 8 unclear. Method and limits: https://github.com/enzoblain/Emptyenv/blob/main/docs/problem.md

### Solution

The money sits in a smart account, a Soroban contract. For each payment the server asks Vercel for an identity token whose audience is the hash of that exact call. The contract verifies the RSA signature, the project, the `production` environment and the hash, then applies its rules: daily cap, allowed recipients, a pause that the owner controls with a passkey.

In code already moved to the Emptyenv SDK, which calls its `pay` with a separate fee key, one line changes: the payer becomes `vercelSigner({ account })` instead of `Keypair.fromSecret(...)`.

### Demo

[Recorded run of the local site](https://github.com/enzoblain/Emptyenv/blob/main/docs/images/demo-site.webp) (animated screens with captions, 56 seconds, waits shortened): a payment, then the refusals. It is not a run on Vercel: a local test issuer plays it. Its account and transactions: https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md#the-recording

With Node 24 or later, no key or account needed:

```bash
git clone https://github.com/enzoblain/Emptyenv.git && cd Emptyenv
npm run demo    # pays, then attacks the account, on testnet
npm run site    # the same on a page, at http://localhost:3219
```

### Criteria and proof

| Criterion | What we show | Proof |
|---|---|---|
| Working product | A payment from the account, on testnet | https://stellar.expert/explorer/testnet/tx/eb153ceb04105adb78d206f7cc1127b9e966be381b7d30a943090a4da3e4ee5e |
| Working product | A preview's token refused, the same call with a test-issuer token that names the production environment paid | https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e and https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a |
| Working product | A replay refused | https://stellar.expert/explorer/testnet/tx/92a54de15a0a000d31f9b911567f8a1221f1c2558436d781eeddfd2ea73147f5 |
| Innovation | A server's deployment identity (project, production and not preview) as the signature of a payment, with the payment rules in the contract | https://github.com/enzoblain/Emptyenv/tree/main/soroban/src/verifier |
| Market fit | For Vercel apps that pay: an SDK signer, a command that creates the account, a kill switch | https://github.com/enzoblain/Emptyenv/blob/main/docs/sdk.md |
| Code quality | Contract, SDK, command and site tests in CI; the deployed code is rebuilt and compared byte for byte | https://github.com/enzoblain/Emptyenv/blob/main/.github/workflows/ci.yml |

Transactions are from 2026-12-25; their results are written in https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md. Explorer links work until testnet is reset. Account contract of one full demo run: `CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO` (https://stellar.expert/explorer/testnet/contract/CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO).

### Similar projects

Tying a signed identity token to one call is not new. What we add is whose identity it is, a server's deployment, with the payment rules in the contract.

- **Nilkey** (https://github.com/lidxgoesgiri/nilkey): the same mechanism for GitHub Actions, to upgrade a contract without a stored key. It is ahead of us: real GitHub tokens on testnet, a public site and API, and a second repository that uses it.
- **LetMeIn** (https://github.com/astrorehan/letmein, same hackathon): a Soroban contract checks Google's token, bound to one action, to recover a person's account.
- **Vercel KMS** (https://vercel.com/docs/kms, beta): signs without a key in the environment and publishes no token. Vercel advises one issuer per project and environment, so a contract trusting that key gets the separation, enforced by Vercel rather than read by the contract. We found no spending limit in its documentation. It is our fallback.
- Zero-knowledge Google logins on Stellar (StellaRay, stellar-zklogin) are a different approach.

### Limits

- Malicious code in the server, or a stolen function token, pays within the rules. Code running in a production build may also be able to pay with the build's token (not verified).
- A stolen function token works until it expires, also after `resume`: stay paused until tokens issued before the theft have expired. Vercel documents two hours for a function token; the life of a token exchanged from it is not documented or measured.
- Vercel is trusted: whoever holds its signing key can pay within the rules. If Vercel changes its key, payments stop until the owner adds the new one and its delay (1 hour to 30 days) passes.
- A stolen passkey can withdraw everything. A lost one cannot be recovered.
- A stolen fee key spends its own XLM and blocks payments, not the account's money.
- The cap follows UTC days: up to twice the cap can leave around midnight.
- With Vercel's tokens, each payment would publish the team, project, environment and deployment names on the ledger.
- The RSA verification is written by hand and has not been audited: Soroban has no host function for it. It is tested with 263 official vectors, from Wycheproof and NIST: https://github.com/enzoblain/Emptyenv/blob/main/soroban/testdata/README.md
- Vercel only, testnet only, no audit.

### Unfinished

The live run on Vercel (token measurement, choice between OIDC and KMS, public site), publication of the package on npm, and an audit.
