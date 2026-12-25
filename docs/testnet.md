# Testnet evidence

Run on 2026-12-25 on Stellar testnet (protocol 30), with throwaway keys, test XLM, and a software key as the passkey.

**The tokens come from a local test issuer** (`https://test-issuer.invalid/emptyenv`), not from Vercel. The account was deployed to trust that issuer's key.

- Account: [`CAINMJX34JEYG6G34OYRMILVUHT7R6O4YGMDHWS7RZTJKQYEJJWHTQSS`](https://stellar.expert/explorer/testnet/contract/CAINMJX34JEYG6G34OYRMILVUHT7R6O4YGMDHWS7RZTJKQYEJJWHTQSS)
- Token: test XLM, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Code: SHA-256 `52c18ff93d3394a94c398f497729592b70ef85ce033ece3c6950f51aeb7cbed3`, built on macOS with Rust 1.97.1 and stellar CLI 28.1.0
- Rules: 5 XLM per day, one recipient

## Transactions

| What | Result |
|---|---|
| Deployment with the constructor | [succeeded](https://stellar.expert/explorer/testnet/tx/15801313d20166a8e4cdf0b05ad6eb3a249476a19f9c524a88a01483d3cf0624) |
| Payment of 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/037898cf4344f3892be2f6a8bcbc43c5ec550f214661f7b561b38a9414c2b327) |
| The same authorization again | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/6c955a7685c51a6883b5e680d8cb036314c8c7585277f0b85dec35b5e3d843d9) |
| Token from a preview deployment | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/f325ceedda121c16cd3fa1a251969e4c3633f62ce885265723c3f8ffa849264d) |
| Token issued for another call | [refused, 16 `WrongAudience`](https://stellar.expert/explorer/testnet/tx/b1c7837e03c99ccdb9e0771d66333edee01ed540b36e0a83147ecf80b3fd6cc9) |
| Owner pauses the account | [succeeded](https://stellar.expert/explorer/testnet/tx/a35038c332ad47dd919a25526d639244474291bb17b51b6a87dea36071019e4f) |
| Owner resumes it | [succeeded](https://stellar.expert/explorer/testnet/tx/f5d5a37dee715ba6c1d44a35e7e748bb8d3157ae92db034e0ae592579d6b4896) |
| Second payment of 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/08e438a65eadde129e7481cd028bb65afaff8469bf778f90ea42c62a043cad71) |

A refusal normally stops at the simulation and sends nothing. The three above were sent anyway, with the resources of the accepted payment, to leave a trace on the ledger.

Refused in simulation, not sent: another project (17), over the cap (7), unknown recipient (6), payment while paused (1), and a server token trying to resume a paused account (1).

## SDK and command

Run on 2026-12-25 with `npm run testnet`: the [SDK](sdk.md) and the account command, on the code above. **Tokens come from the local test issuer**, not from Vercel. Keys were thrown away.

- Account owned by the software test owner: [`CAZQPJJJFNGHP3UGLVFSOK2QG5MXC7FGNYCMOJBFIC55SITKEK6HW7RY`](https://stellar.expert/explorer/testnet/contract/CAZQPJJJFNGHP3UGLVFSOK2QG5MXC7FGNYCMOJBFIC55SITKEK6HW7RY)
- Account owned by a passkey, created on the command's page in Chrome with a virtual device: [`CAUX3UTKBGB2SF3EXHGA7YV7EQTLNH4H6W5AK2TCZZMWXSNJG257THPU`](https://stellar.expert/explorer/testnet/contract/CAUX3UTKBGB2SF3EXHGA7YV7EQTLNH4H6W5AK2TCZZMWXSNJG257THPU)

| What | Result |
|---|---|
| `create`, software owner | [deployed](https://stellar.expert/explorer/testnet/tx/02cad602f7cc91c34f35b4b786e29b496d8d99ad8ac1bd8f5ab13b3b3318f891) |
| `fund` | [10 XLM](https://stellar.expert/explorer/testnet/tx/e90eee46fe470e088a7616e3f0c45b215a9e9d0f945d3cbd22f5cba06b614549) |
| [Sample function](../sdk/examples/payout.ts) with `vercelSigner` pays 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/7378d6045725c6ade3c32e23111eae3dd21dea66a884cdc00df92ea27b0cdd5d) |
| `pause` | [succeeded](https://stellar.expert/explorer/testnet/tx/b0292ad9688ba4788121c680c4762bdf35187dd35752cab5fb3bb1134eb20828) |
| `resume` | [succeeded](https://stellar.expert/explorer/testnet/tx/a6d41369d28927c1d889580bbf2e980cd0bd11404aa101a8931f4efca9adcfe5) |
| Second payment, saved before sending | [paid](https://stellar.expert/explorer/testnet/tx/d43319caab39484f944634c970423d659b405abeee0a334e6f9d08c2f2648745) |
| The saved payment submitted again | recognized as made, nothing sent, recipient's balance unchanged |
| Same `pay` call with a plain `Keypair` | [paid](https://stellar.expert/explorer/testnet/tx/928c25e5a0f3c5a5c35b919e2520ad029d80f53655089c6f2b2cea98c1c0a2c5) |
| `withdraw` 1 XLM | [succeeded](https://stellar.expert/explorer/testnet/tx/8d1df38403bb9cbc1035dcb80945d72474c3487811f60e388d062c08c0554484) |
| `create`, passkey owner | [deployed](https://stellar.expert/explorer/testnet/tx/1a4a19a11908e65c7c78c659549e6fedb933d7df73ec7b5a1c792ca809f57b03) |
| `pause` and `resume` with the passkey | [paused](https://stellar.expert/explorer/testnet/tx/f75d7ee307b74a00788d69b1c4f7f6e1f4b56f81d7f75b816f0a2828b57679cc), [resumed](https://stellar.expert/explorer/testnet/tx/04e097ee27f0f8984c94324404e835007ede44e03ac47086f8aae9c2e74f7156) |

The sample function reported these refusals, found by the simulation and not sent:

| Payment | Reason reported |
|---|---|
| Token from a preview deployment | `The identity token does not come from a production deployment. (18 WrongEnvironment)` |
| Token for another call | `The identity token was issued for another call. (16 WrongAudience)` |
| Token of another project | `The identity token belongs to another project. (17 WrongProject)` |
| 5 XLM, with 1 of 5 already paid today | `The amount is more than what is left of the daily cap. (7 OverCap)` |
| Recipient not allowed | `The recipient is not on the account's allow list. (6 UnknownRecipient)` |
| While paused | `The owner paused this account. (1 Paused)` |

- These authorizations use `AddressV2` credentials, which stellar-sdk 17 asks for by default. The first run above used `Address`.
- `create --team` was also run once with the keys Vercel publishes: [deployed](https://stellar.expert/explorer/testnet/tx/9792c24706e664ef23d8cf01deb0fa5f8fd561c88eae2f227ee90d21b0bb003d). That account names a made-up project and never received a token or money.

## One-command demo

Run on 2026-12-25 with `npm run demo`, from a new clone with only Node 24.24 and an empty npm cache: 56 seconds, installation included. **Tokens come from the local test issuer**, not from Vercel. Every run makes a new account.

- Account: [`CCNWPGLPRX7FUCWTMLLBIHKFU4B3BCBR5EC2BFESEL5CCYQVIODIJO4W`](https://stellar.expert/explorer/testnet/contract/CCNWPGLPRX7FUCWTMLLBIHKFU4B3BCBR5EC2BFESEL5CCYQVIODIJO4W)
- Code downloaded from the account: SHA-256 `52c18ff93d3394a94c398f497729592b70ef85ce033ece3c6950f51aeb7cbed3`

| What | Result |
|---|---|
| Deployment | [succeeded](https://stellar.expert/explorer/testnet/tx/d6e814af524d6baa0438bc756c9b61388c4476dd84c021eeac852c1771321b95) |
| Sample function pays 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/199620f6d3de4afd6c6991beeac609ff62fdbd2160d1d2f8efa2e7acbb516a79) |
| Payment without a token | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/1cf37f09d0af2df575421bbbb61957f7dba20f9c0abf7d92d35868bb614cd6ea) |
| The first authorization, copied from the ledger and sent again | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/61dfe05c74fe27392b7398500df22df7d75388431e95391079124bc5733b7845) |
| Token from a preview deployment | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/22ac33d4eb341bf676393783c0f6b823c531265757464eae88cdcd41815f9e73) |
| The very same call, same nonce, with a production token | [paid](https://stellar.expert/explorer/testnet/tx/a3bcde127517799338ec4f64bceebc33fbe8b5567aace982fe3b7223abef56ff) |
| Owner pauses the account | [succeeded](https://stellar.expert/explorer/testnet/tx/cf5de6ad1d8b5b1b8b7581773eabcbd94868ebae9bf9355052b7087434ddc31e) |

Refused in simulation, not sent:

| Call | Reason |
|---|---|
| Payment signed by the fee key; new recipient signed by the fee key | `Error(Auth, InvalidAction)`: not a proof the account knows |
| Token signed by the thief's own key; bad padding | 14 `BadSignature` |
| The function's ordinary token; the old token on another payment; token for another call | 16 `WrongAudience` |
| Another project | 17 `WrongProject` |
| Expired token | 19 `Expired` |
| Over the daily cap | 7 `OverCap` |
| Recipient not allowed | 6 `UnknownRecipient` |
| Expiry written as text; `environment` given twice | 10 `MalformedToken` |
| Correct payment while paused | 1 `Paused` |

## Contract code

Accounts are created from code already installed on testnet, so nobody needs Rust. To check it:

- **Build it:** `stellar contract build --locked` in `soroban/`, with the versions above, gives this hash on macOS and on the Linux of CI. CI compares its build with [`contracts/emptyenv_account.wasm`](../contracts/emptyenv_account.wasm), byte for byte.
- **Compare it:** `npm run demo` downloads the code of the account it created and hashes it.

If testnet was reset and no longer has the code, the demo installs that file first. The account command does it with `--wasm contracts/emptyenv_account.wasm`.

### Keep it alive

Code on the ledger has an expiry. It was extended on 2026-12-25 by 180 days, the most the network allows, to ledger 9547109, around 2027-06-23: [transaction](https://stellar.expert/explorer/testnet/tx/bbfe4e5d8c603d360f9067586fa53b0e90fd950ca0c5fecf1eb26dd03dc00985), 54.1 test XLM. After that date the code is archived, not lost: the next deployment restores it and pays for it.

Anyone can extend it again, with the Stellar CLI and a throwaway key:

```bash
stellar keys generate extender --network testnet --fund
stellar contract extend --network testnet --source-account extender --durability persistent \
  --ledgers-to-extend 3110399 \
  --wasm-hash 52c18ff93d3394a94c398f497729592b70ef85ce033ece3c6950f51aeb7cbed3
stellar keys rm extender
```

If testnet answers with an error, run the second command again.

## Cost

| | Payment, 1121-byte token | Payment, 4046-byte token | Owner action | Limit per transaction |
|---|---|---|---|---|
| Instructions | 23.3 M | 26.5 M | 4.7 M | 400 M |
| Entries read only / written | 4 / 5 | 4 / 5 | 1 / 2 | 400 together, 200 written |
| Bytes written | 1196 | 1196 | 704 | 132,096 |
| Transaction size, bytes | 2336 | 5260 | 832 | 132,096 |
| Fee charged, XLM | 0.0024 | 0.0031 | 0.0008 | |

- The size of a real Vercel token is not known yet; 4096 bytes is the most the contract accepts. [This payment](https://stellar.expert/explorer/testnet/tx/eb080450719849d2b2056721274a064eb921b5bc4fa05bfbbc97a69519d1c6da) measured the longer one.
- The first payment cost 0.0149 XLM, more than the next ones.
- Uploading the code cost 2.2 XLM, once for all accounts. Deploying an account cost 0.14 XLM.
- Instructions and sizes come from the simulation, fees from the ledger. Limits were read from the network the same day.
