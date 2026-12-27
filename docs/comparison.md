# Comparison with similar projects

Who holds the key, what the chain verifies, and whether a spending cap and a list of recipients are enforced on chain. Every page was read on 2026-12-26. **"Not found" means not in the linked pages**, not that it does not exist. None of these products was run for this page.

| | Who holds the key | What the chain verifies | Cap on chain | Recipients on chain |
|---|---|---|---|---|
| **Emptyenv** | Vercel holds the key that signs tokens. The server holds only a small fee key, with no right over the money. | Vercel's signature, the project, the `production` environment and the hash of the exact call. [Shown live](testnet.md#live-site) on 2026-12-27. | yes, per UTC day | yes |
| **[Vercel KMS](https://vercel.com/docs/kms)** (beta) | Vercel. A [project grant](https://vercel.com/docs/kms/concepts/project-grants) says which project and environments may sign. | A signature by that key. Vercel checks the project and environment before it signs. | not found | not found |
| **Vercel OIDC and AWS KMS**, a combination **we did not test** | AWS. Vercel's guide limits [an AWS role](https://vercel.com/docs/oidc/aws) to one project and environment; AWS KMS signs with [Ed25519](https://aws.amazon.com/about-aws/whats-new/2025/11/aws-kms-edwards-curve-digital-signature-algorithm/), the signature of ordinary Stellar accounts. | A signature by that key. AWS checks the project and environment. | not found | not found |
| **[OpenZeppelin smart accounts](https://docs.openzeppelin.com/stellar-contracts/accounts/smart-account)**, a library | The signers you choose: keys, passkeys, other accounts, or anything a [verifier contract](https://docs.openzeppelin.com/stellar-contracts/accounts/signers-and-verifiers) can check. | Their signatures, and that a rule of the account allows the call. | yes, over a rolling period: [`spending_limit`](https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/src/policies/spending_limit.rs) | [`recipient_guard`](https://github.com/OpenZeppelin/stellar-contracts/blob/v0.9.0-rc.1/packages/accounts/src/policies/recipient_guard.rs), in 0.9.0-rc.1; not in 0.8.0 |
| **[OpenZeppelin Relayer](https://docs.openzeppelin.com/relayer/stellar)**, a service you run | For Stellar, a [keystore file, AWS KMS, Google Cloud KMS or Turnkey](https://docs.openzeppelin.com/relayer/configuration/signers). | A signature by that key. | not found; its own policies cover fees, not amounts | not found |
| **[Crossmint wallets](https://docs.crossmint.com/wallets/overview)** | The [signer you choose](https://docs.crossmint.com/wallets/concepts/signer-security): a secret on your server, a cloud KMS, a passkey, and others. | That signer, checked by the wallet's contract. | [offered on Stellar](https://docs.crossmint.com/wallets/guides/signers/scopes) per signer. Crossmint says in general that [transaction rules are enforced on chain](https://docs.crossmint.com/wallets/overview); a statement specific to Stellar: not found | the same |
| **[LetMeIn](https://github.com/astrorehan/letmein)** (same hackathon) | A person's passkey. Google signs the login used for recovery. | The passkey, or Google's token bound to one action. | yes, daily, on the Google login only | not found |
| **[Nilkey](https://github.com/lidxgoesgiri/nilkey)** | GitHub holds the key that signs tokens. No release key is stored. | GitHub's signature, the repository, workflow, branch, environment and exact call. | not found: it upgrades contracts, it does not make payments | [a list of allowed calls](https://github.com/lidxgoesgiri/nilkey/blob/main/docs/architecture.md), whose arguments can be fixed |

## What each does better

- **Vercel KMS and AWS KMS** publish no token and need no RSA verification written by hand. A contract that trusts such a key can add a cap and a list of recipients. That is our [fallback](token-spike.md#choice-and-switch-rule), which is [not built](architecture.md#switching-to-vercel-kms). Vercel [advises one issuer per project and environment](https://vercel.com/docs/kms#best-practices), so the separation exists there too, enforced by Vercel.
- **OpenZeppelin's accounts** are a general library with more rules than ours. LetMeIn and Nilkey each added a token verifier to them, so a verifier like ours could be added too. We have not tried.
- **Nilkey** has live proof too, for another use: it upgrades contracts from GitHub Actions and makes no payments. It has [runs on testnet with real GitHub tokens](https://github.com/lidxgoesgiri/nilkey/blob/main/evidence/README.md), a [public site](https://nilkey.vercel.app) and API, and a [second repository](https://github.com/lidxgoesgiri/nilkey-example) by the same author that uses it. Read again on 2026-12-27.
- **LetMeIn** has a public site and a package on npm.

## Why not a KMS key plus an OpenZeppelin account?

It is a sound choice, and for many teams a simpler one to trust: no token is published, no RSA verification is written by hand, and the account can hold the cap. We have not tried it.

- **What changes:** Vercel or AWS checks the project and the environment before it signs. The chain sees only a valid signature, not which deployment asked.
- **What is left to build:** for OpenZeppelin's accounts we read ready-made helpers for [Ed25519 and passkeys](https://docs.openzeppelin.com/stellar-contracts/accounts/signers-and-verifiers) only. An Ed25519 key in AWS KMS fits the first. A Vercel KMS signature with `ES256` is not a passkey's, so it would need its own verifier contract.

## What Emptyenv does differently

The chain itself checks which deployment asks (this project, production and not preview) and for which exact call. No service that we run is involved, and no AWS account is needed. The price: Vercel is trusted, each payment publishes a token that names the project, and it relies on Vercel refusing to exchange a published token, which we [measured once](token-spike.md#measured-by-us) and Vercel does not document.

Zero-knowledge Google logins on Stellar ([StellaRay](https://github.com/Adwaitbytes/StellaRay), [stellar-zklogin](https://github.com/nobak-net/stellar-zklogin)) are a different approach.
