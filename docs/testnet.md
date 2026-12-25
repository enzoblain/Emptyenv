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

- Account owned by the software test owner: [`CCMPUYGBR64FJ73PXYRQZ4CJPNXLWZ7MT2EL2IDJFIU4JFP36GO4CBUK`](https://stellar.expert/explorer/testnet/contract/CCMPUYGBR64FJ73PXYRQZ4CJPNXLWZ7MT2EL2IDJFIU4JFP36GO4CBUK)
- Account owned by a passkey, created on the command's page in Chrome with a virtual device: [`CDK4V6HIROY23MLLCYPI7AFPFEJJW26FN6YFU3QEGIIIRWVUTYGTGLWC`](https://stellar.expert/explorer/testnet/contract/CDK4V6HIROY23MLLCYPI7AFPFEJJW26FN6YFU3QEGIIIRWVUTYGTGLWC)

| What | Result |
|---|---|
| `create`, software owner | [deployed](https://stellar.expert/explorer/testnet/tx/83f5262a4f83260ba48071deccbe026012d3a96aa8a99cc62da8454613c2670a) |
| `fund` | [10 XLM](https://stellar.expert/explorer/testnet/tx/1d8527843ec992079408ea415f337d28cf65a5869a4a70bf77af29a8c129d57d) |
| [Sample function](../sdk/examples/payout.ts) with `vercelSigner` pays 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/857922d318d1dcff75736e4b33298cb3b1f342fcbcfbb04c412c4f09e7b59401) |
| `pause` | [succeeded](https://stellar.expert/explorer/testnet/tx/ee1ba594531798beacd13d457184d090d2c080bb139d3557258cb5c082ed3065) |
| `resume` | [succeeded](https://stellar.expert/explorer/testnet/tx/cee8e4993e78fa5207a0c722ae5eb6c58872d61ec9c6d4643e32798080a64314) |
| Second payment, saved before sending | [paid](https://stellar.expert/explorer/testnet/tx/0421c681c0acb81b645b170929ece375f45cce8555ded16518d0544347c9d352) |
| The saved payment submitted again | recognized as made, nothing sent, recipient's balance unchanged |
| Same `pay` call with a plain `Keypair` | [paid](https://stellar.expert/explorer/testnet/tx/610ae2a6cdfb66d2bf20d7df4ea4ffeaabb0cf055a14c5a9a443add78cf095ce) |
| `withdraw` 1 XLM | [succeeded](https://stellar.expert/explorer/testnet/tx/65542daf5bf31ccba26e31d3daf291df9cb70449a2b485a91637aa5408bbe45c) |
| `create`, passkey owner | [deployed](https://stellar.expert/explorer/testnet/tx/87a79f0d2d6fb8841598cd97ebb4d7f2553a186e324e1c7281c63da777add218) |
| `pause` and `resume` with the passkey | [paused](https://stellar.expert/explorer/testnet/tx/44adf20423a79927e49c1b9be2d61a53070f595332d48c5df88eb6e2097d96be), [resumed](https://stellar.expert/explorer/testnet/tx/7bb7ae51d049da9f1c8128a6cd74858597d387621e98a59744292e55c239f945) |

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
