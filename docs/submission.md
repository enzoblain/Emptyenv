# Submission text

Ready to paste into DoraHacks. It says the same as the [README](../README.md): change both together.

---

## Emptyenv

**Pay on Stellar from your Vercel app with no key to the money on the server: the only key left there is a small fee key that pays network fees and has no right over the money.**

Repository: https://github.com/enzoblain/Emptyenv

**Status:** Stellar testnet only, not audited. **Nothing has run on Vercel yet:** every identity token so far comes from a local test issuer that plays Vercel, and the site is not online. One open question decides the design: would Vercel exchange a token already published on the ledger for a new one? If it would, OIDC tokens are replaced by Vercel KMS.

### Problem

An app that pays from its server usually keeps the account's secret key in an environment variable. Whoever reads it once can send the money anywhere, from anywhere, and no rule on the account stops them.

### Solution

The money sits in a smart account, a Soroban contract. For each payment the server asks Vercel for an identity token whose audience is the hash of that exact call. The contract verifies the RSA signature, the project, the `production` environment and the hash, then applies its rules: daily cap, allowed recipients, a pause that the owner controls with a passkey.

In code that already calls `pay` with a separate fee key, one line changes: the payer becomes `vercelSigner({ account })` instead of `Keypair.fromSecret(...)`.

### Demo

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
| Working product | A preview's token refused, the same call with a production token paid | https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e and https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a |
| Working product | A replay refused | https://stellar.expert/explorer/testnet/tx/92a54de15a0a000d31f9b911567f8a1221f1c2558436d781eeddfd2ea73147f5 |
| Innovation | A Soroban account that verifies an RS256 identity token made for one call | https://github.com/enzoblain/Emptyenv/tree/main/soroban/src/verifier |
| Market fit | For Vercel apps that pay: an SDK signer, a command that creates the account, a kill switch | https://github.com/enzoblain/Emptyenv/blob/main/docs/sdk.md |
| Code quality | Contract, SDK, command and site tests in CI; the deployed code is rebuilt and compared byte for byte | https://github.com/enzoblain/Emptyenv/blob/main/.github/workflows/ci.yml |

Transactions are from 2026-12-25; their results are written in https://github.com/enzoblain/Emptyenv/blob/main/docs/testnet.md. Explorer links work until testnet is reset. Account contract of one full demo run: `CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO` (https://stellar.expert/explorer/testnet/contract/CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO).

### Similar projects

- **Nilkey** (https://github.com/lidxgoesgiri/nilkey) uses the same mechanism for GitHub robots, to upgrade a Soroban contract without a stored key, and has run with real GitHub tokens. Emptyenv is for payments from a Vercel app, with a cap, an allow list and a pause.
- **Vercel KMS** (https://vercel.com/docs/kms, beta) already signs without a key in the environment and publishes no token. We found no spending limit in its documentation, and a contract that only checks its signature cannot see the project or environment. It is our fallback.

### Limits

- Malicious code in the server, or a stolen function token, pays within the rules.
- A stolen function token stays usable until it expires, also after `resume`: stay paused until tokens issued before the theft have expired. Vercel documents two hours for a function token; the life of a token exchanged from it is not documented or measured.
- A stolen fee key can spend its own XLM and block payments, not touch the account's money.
- A lost passkey cannot be recovered.
- The cap follows UTC days: up to twice the cap can leave around midnight.
- With Vercel's tokens, each payment would publish the team, project, environment and deployment names on the ledger.
- Vercel only, testnet only, no audit.

### Unfinished

The live run on Vercel (token measurement, choice between OIDC and KMS, public site), publication of the package on npm, and an audit.
