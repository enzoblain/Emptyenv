# Emptyenv

> Pay from your Vercel app on Stellar with no key to the money on the server.

Built for **Stellar Hacks: Full Orbit**.

## Demo

- Live app: _coming soon_
- Demo video: _coming soon_

## The problem

Apps that pay from a server keep the account's secret key in an environment variable. Whoever reads it once can empty the account from anywhere.

## The solution

The money sits in a smart account. For each payment the server asks Vercel for a signed identity token bound to that exact call, and the contract checks the signature, project, environment, daily cap and recipient.

The server still holds a small fee key that pays network fees. It has no right over the money.

In the code, one line changes:

```ts
// Before: const payer = Keypair.fromSecret(process.env.PAYER_SECRET_KEY!);
const payer = vercelSigner({ account: process.env.EMPTYENV_ACCOUNT_ID! });
```

Payments, retries, errors and the account command: [docs/sdk.md](docs/sdk.md).

## How it works

```mermaid
flowchart LR
    F[Vercel function] -- "hash of this payment" --> V[Token issuer]
    V -- "signed token for this hash" --> F
    F -- "transfer + token, fees paid by the fee key" --> T[Token contract]
    T -- "authorized?" --> A[Emptyenv account]
    O[Owner's passkey] -- "rules, kill switch, withdrawal" --> A
```

The account contract recomputes the hash, then checks its rules and the token. Details, traps and limits: [docs/architecture.md](docs/architecture.md).

**Status:** the contract, the SDK and the account command work on testnet with tokens from a local **test issuer**, not yet with Vercel's. The demo site is not built yet.

## Built with Stellar

- **Soroban custom account** (`__check_auth`): the money sits in a contract that decides what to authorize. [`soroban/src/lib.rs`](soroban/src/lib.rs)
- **RSA in a contract**: the host has no RSA function, so the contract verifies the RS256 signature itself, for about 23 M instructions per payment. [`soroban/src/verifier/`](soroban/src/verifier/)
- **`secp256r1` host function**: the owner acts with a passkey. [`soroban/src/owner.rs`](soroban/src/owner.rs)

- **stellar-sdk authorization entries**: `vercelSigner` is a `SigningCallback`, used where a `Keypair` would sign. [`sdk/src/signer.ts`](sdk/src/signer.ts)
- **Soroban RPC**: every payment is simulated with its signed entry, and its nonce is read back so that a retry never pays twice. [`sdk/src/authorized-call.ts`](sdk/src/authorized-call.ts)

Contract, transactions and measured costs: [docs/testnet.md](docs/testnet.md).

## Getting started

### Prerequisites

- Node 24
- For the contract only: Rust 1.97.1 with the `wasm32v1-none` target
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.0, only to build the contract

### Pay on testnet

```bash
npm ci
npm run testnet
```

The second command creates an account with throwaway keys, pays from a sample function, shows six refusals, then pauses, resumes and withdraws. It prints a link for each transaction. Tokens come from the local test issuer, because only a Vercel deployment gets real ones.

### Create your own account

```bash
npm run emptyenv -- --help
```

### Run the tests

```bash
npm test
```

### Test and build the contract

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
contracts/  example data shared by the contract and its clients
docs/       contract interface, architecture, testnet evidence, roadmap
demo/       demo site (not built yet)
spike/      throwaway Vercel function that measures OIDC tokens
```

## Roadmap

## Team

[enzoblain](https://github.com/enzoblain)

## License

[Apache License 2.0](LICENSE)
