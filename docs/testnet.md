# Testnet evidence

**Real Vercel tokens: only in [Live site](#live-site)**, on 2026-12-27. Everything else used test tokens.

The first run was on 2026-12-25 on Stellar testnet (protocol 30), with throwaway keys, test XLM, and a software key as the passkey.

**Its tokens come from a local test issuer** (`https://test-issuer.invalid/emptyenv`), not from Vercel. The account was deployed to trust that issuer's key.

- Account: [`CAINMJX34JEYG6G34OYRMILVUHT7R6O4YGMDHWS7RZTJKQYEJJWHTQSS`](https://stellar.expert/explorer/testnet/contract/CAINMJX34JEYG6G34OYRMILVUHT7R6O4YGMDHWS7RZTJKQYEJJWHTQSS)
- Token: test XLM, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Code: SHA-256 `52c18ff93d3394a94c398f497729592b70ef85ce033ece3c6950f51aeb7cbed3`, built on macOS with Rust 1.97.1 and stellar CLI 28.1.0
- Rules: 5 XLM per day, one recipient

## How long this evidence lasts

- **The tables stand alone:** each transaction has its link, result, ledger and time. Success or failure, ledger and time were read from the ledger on 2026-12-25; refusal codes are those reported during the runs. The explorer's page of a refused transaction shows only "Failed", not the code.
- **Testnet RPC servers keep transactions and events for about seven days** (120,960 ledgers). The refusal codes can no longer be read from them afterwards.
- **The explorer links depend on testnet not being reset.** A reset deletes every account and transaction here.
- **`npm run demo` makes new evidence at any time.** It only reads transactions that it has just sent.

## Transactions

| What | Result | Ledger, time (UTC) |
|---|---|---|
| Deployment with the constructor | [succeeded](https://stellar.expert/explorer/testnet/tx/15801313d20166a8e4cdf0b05ad6eb3a249476a19f9c524a88a01483d3cf0624) | 6435596, 12:27:19 |
| Payment of 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/037898cf4344f3892be2f6a8bcbc43c5ec550f214661f7b561b38a9414c2b327) | 6435598, 12:27:29 |
| The same authorization again | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/6c955a7685c51a6883b5e680d8cb036314c8c7585277f0b85dec35b5e3d843d9) | 6435599, 12:27:34 |
| A preview's token | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/f325ceedda121c16cd3fa1a251969e4c3633f62ce885265723c3f8ffa849264d) | 6435600, 12:27:39 |
| Token issued for another call | [refused, 16 `WrongAudience`](https://stellar.expert/explorer/testnet/tx/b1c7837e03c99ccdb9e0771d66333edee01ed540b36e0a83147ecf80b3fd6cc9) | 6435601, 12:27:44 |
| Owner pauses the account | [succeeded](https://stellar.expert/explorer/testnet/tx/a35038c332ad47dd919a25526d639244474291bb17b51b6a87dea36071019e4f) | 6435602, 12:27:49 |
| Owner resumes it | [succeeded](https://stellar.expert/explorer/testnet/tx/f5d5a37dee715ba6c1d44a35e7e748bb8d3157ae92db034e0ae592579d6b4896) | 6435603, 12:27:54 |
| Second payment of 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/08e438a65eadde129e7481cd028bb65afaff8469bf778f90ea42c62a043cad71) | 6435604, 12:27:59 |

A refusal normally stops at the simulation and sends nothing. The three above were sent anyway, with the resources of the accepted payment, to leave a trace on the ledger.

Refused in simulation, not sent: another project (17), over the cap (7), unknown recipient (6), payment while paused (1), and a server token trying to resume a paused account (1).

## SDK and command

Run on 2026-12-25 with `npm run testnet`: the [SDK](sdk.md) and the account command, on the code above. **Tokens come from the local test issuer**, not from Vercel. Keys were thrown away.

- Account owned by the software test owner: [`CAZQPJJJFNGHP3UGLVFSOK2QG5MXC7FGNYCMOJBFIC55SITKEK6HW7RY`](https://stellar.expert/explorer/testnet/contract/CAZQPJJJFNGHP3UGLVFSOK2QG5MXC7FGNYCMOJBFIC55SITKEK6HW7RY)
- Account owned by a passkey, created on the command's page in Chrome with a virtual device: [`CAUX3UTKBGB2SF3EXHGA7YV7EQTLNH4H6W5AK2TCZZMWXSNJG257THPU`](https://stellar.expert/explorer/testnet/contract/CAUX3UTKBGB2SF3EXHGA7YV7EQTLNH4H6W5AK2TCZZMWXSNJG257THPU)

| What | Result | Ledger, time (UTC) |
|---|---|---|
| `create`, software owner | [deployed](https://stellar.expert/explorer/testnet/tx/02cad602f7cc91c34f35b4b786e29b496d8d99ad8ac1bd8f5ab13b3b3318f891) | 6436471, 13:40:14 |
| `fund` | [10 XLM](https://stellar.expert/explorer/testnet/tx/e90eee46fe470e088a7616e3f0c45b215a9e9d0f945d3cbd22f5cba06b614549) | 6436473, 13:40:24 |
| [Sample function](../sdk/examples/payout.ts) with `vercelSigner` pays 1 XLM | [paid](https://stellar.expert/explorer/testnet/tx/7378d6045725c6ade3c32e23111eae3dd21dea66a884cdc00df92ea27b0cdd5d) | 6436474, 13:40:29 |
| `pause` | [succeeded](https://stellar.expert/explorer/testnet/tx/b0292ad9688ba4788121c680c4762bdf35187dd35752cab5fb3bb1134eb20828) | 6436477, 13:40:44 |
| `resume` | [succeeded](https://stellar.expert/explorer/testnet/tx/a6d41369d28927c1d889580bbf2e980cd0bd11404aa101a8931f4efca9adcfe5) | 6436479, 13:40:54 |
| Second payment, saved before sending | [paid](https://stellar.expert/explorer/testnet/tx/d43319caab39484f944634c970423d659b405abeee0a334e6f9d08c2f2648745) | 6436480, 13:40:59 |
| The saved payment submitted again | recognized as made, nothing sent, recipient's balance unchanged | no transaction |
| Same `pay` call with a plain `Keypair` | [paid](https://stellar.expert/explorer/testnet/tx/928c25e5a0f3c5a5c35b919e2520ad029d80f53655089c6f2b2cea98c1c0a2c5) | 6436484, 13:41:19 |
| `withdraw` 1 XLM | [succeeded](https://stellar.expert/explorer/testnet/tx/8d1df38403bb9cbc1035dcb80945d72474c3487811f60e388d062c08c0554484) | 6436485, 13:41:24 |
| `create`, passkey owner | [deployed](https://stellar.expert/explorer/testnet/tx/1a4a19a11908e65c7c78c659549e6fedb933d7df73ec7b5a1c792ca809f57b03) | 6436487, 13:41:34 |
| `pause` and `resume` with the passkey | [paused](https://stellar.expert/explorer/testnet/tx/f75d7ee307b74a00788d69b1c4f7f6e1f4b56f81d7f75b816f0a2828b57679cc), [resumed](https://stellar.expert/explorer/testnet/tx/04e097ee27f0f8984c94324404e835007ede44e03ac47086f8aae9c2e74f7156) | 6436488, 13:41:39; 6436489, 13:41:44 |

The sample function reported these refusals, found by the simulation and not sent:

| Payment | Reason reported |
|---|---|
| A preview's token | `The identity token does not come from a production deployment. (18 WrongEnvironment)` |
| Token for another call | `The identity token was issued for another call. (16 WrongAudience)` |
| Token of another project | `The identity token belongs to another project. (17 WrongProject)` |
| 5 XLM, with 1 of 5 already paid today | `The amount is more than what is left of the daily cap. (7 OverCap)` |
| Recipient not allowed | `The recipient is not on the account's allow list. (6 UnknownRecipient)` |
| While paused | `The owner paused this account. (1 Paused)` |

- These authorizations use `AddressV2` credentials, which stellar-sdk 17 asks for by default. The first run above used `Address`.
- `create --team` was also run once with the keys Vercel publishes: [deployed](https://stellar.expert/explorer/testnet/tx/9792c24706e664ef23d8cf01deb0fa5f8fd561c88eae2f227ee90d21b0bb003d). That account names a made-up project and never received a token or money.

## One-command demo

Run on 2026-12-25 with `npm run demo`, from a new clone: 51 seconds, installation included. An earlier run the same day, with only Node 24.24 and an empty npm cache, took 55 seconds. **Tokens come from the local test issuer**, not from Vercel. Every run makes a new account.

- Account: [`CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO`](https://stellar.expert/explorer/testnet/contract/CC7ISCVCVAXP53AMQP2BGQUKI7CSKNR6S55ZWW4PTBKNJZ5EGKDIHUJO)
- Code downloaded from the account: SHA-256 `52c18ff93d3394a94c398f497729592b70ef85ce033ece3c6950f51aeb7cbed3`

| What | Result | Ledger, time (UTC) |
|---|---|---|
| Deployment | [succeeded](https://stellar.expert/explorer/testnet/tx/1c5976189407e5093d31e01a5bcf9020fdb621e5e47e8802a8865dca0dee9f58) | 6437003, 14:24:34 |
| The server pays 1 XLM with `vercelSigner` | [paid](https://stellar.expert/explorer/testnet/tx/eb153ceb04105adb78d206f7cc1127b9e966be381b7d30a943090a4da3e4ee5e) | 6437005, 14:24:44 |
| Payment without a token | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/6378e481729feecd7f8b23ea80e41b6f6931e747beb9f61563f04f4bafcccfd3) | 6437006, 14:24:49 |
| The first authorization, copied from the ledger and sent again | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/92a54de15a0a000d31f9b911567f8a1221f1c2558436d781eeddfd2ea73147f5) | 6437007, 14:24:54 |
| A preview's token | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/5c4ebc669785aad6ea05567bc9696290769a702ca8d16fe970f81f92466b5f4e) | 6437008, 14:24:59 |
| The very same call, same nonce, with a production token | [paid](https://stellar.expert/explorer/testnet/tx/83e4b23b71fef8740204afc36deb15c87f57ecfb97d693913ddc65f9d03b5a1a) | 6437009, 14:25:04 |
| Owner pauses the account | [succeeded](https://stellar.expert/explorer/testnet/tx/4739d553fb7472b93c9bd736753add3206a3dd6a97ff01a63c02279c8d443431) | 6437011, 14:25:14 |

Refused in simulation, not sent:

| Call | Reason |
|---|---|
| Payment signed by the fee key; new recipient signed by the fee key | `Error(Auth, InvalidAction)`: not a kind of proof the account reads |
| New recipient, with an owner approval forged with the thief's own P-256 key | `Error(Auth, InvalidAction)`: wrong signature. The same approval signed by the real owner was accepted |
| Token signed by the thief's own key; bad padding | 14 `BadSignature` |
| The function's ordinary token; the old token on another payment; token for another call | 16 `WrongAudience` |
| Another project | 17 `WrongProject` |
| Expired token | 19 `Expired` |
| Over the daily cap | 7 `OverCap` |
| Recipient not allowed | 6 `UnknownRecipient` |
| Expiry written as text; `environment` given twice | 10 `MalformedToken` |
| Correct payment while paused | 1 `Paused` |

`Error(Auth, InvalidAction)` is a generic code of the network, for any proof that cannot be read or verified. The accepted approval is what shows that the signature made the difference.

## Demo site

Run on 2026-12-25 with `npm run site`: the [demo site](demo-site.md) on a computer, paying Circle's test USDC. **Tokens come from the local test issuer**, not from Vercel. These four were the first content of [`demo/recorded.json`](../demo/recorded.json); the page now shows those of the [live site](#live-site).

- Account: [`CCNF2UM7ZD63IYMVJTMITA7K252LQ6FJCPQYVVXBFVW6XFDYTOR5CF6S`](https://stellar.expert/explorer/testnet/contract/CCNF2UM7ZD63IYMVJTMITA7K252LQ6FJCPQYVVXBFVW6XFDYTOR5CF6S)

| What | Result | Ledger, time (UTC) |
|---|---|---|
| Step 1: the server pays 1 test USDC | [paid](https://stellar.expert/explorer/testnet/tx/1aa37a7a9db3489fe036c3f34e14633f7c33a3da69d27e6d214b1b77fe412861) | 6437203, 14:41:14 |
| Step 2: payment without an identity token | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/604dc53988c4fc3762ab27b4fd8ec472fed9c822c0ee20da0e5195160e20e6ba) | 6437207, 14:41:34 |
| Step 3: the payment of step 1, sent again as it was | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/ec83a0db6c4c235ebd96b1a2601209760b6286f07be4d2499eabd412b03afb90) | 6437206, 14:41:29 |
| Step 4: the same payment, with a preview's token | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/09239c70e9ccd4b7dffc85b35c5337afaf21847ab52187d66b1adf9d803337ed) | 6437208, 14:41:39 |

Refused in simulation during the same run, not sent:

| Call | Reason |
|---|---|
| Payment to the thief, and thief added to the recipients, both signed with the fee key | `Error(Auth, InvalidAction)` |
| With a stolen function token: payment to the thief | 6 `UnknownRecipient` |
| With a stolen function token: more than the daily cap | 7 `OverCap` |
| The old token on a new payment | 16 `WrongAudience` |

With the daily cap full, the same day, on [another account](https://stellar.expert/explorer/testnet/contract/CD5XUJBRSH3H5DUIDVNDW645I64UUZ2CHE3X6I5XSECJDKNLSA33BASK) with a cap of 10.5. Eleven payments of 1 were authorized first, then sent together: the contract accepted ten and refused one for the cap (7 `OverCap`, in simulation). [Enough stayed under the cap](demo-site.md#the-daily-cap) for the attacks:

| What | Result | Ledger, time (UTC) |
|---|---|---|
| Step 2: payment without an identity token | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/ec782c8233c63302e6d11ce867ea1e2a41bc1c97ab0d2c183b575e006a517382) | 6437665, 15:19:44 |
| Step 3: the latest payment, sent again as it was | [refused, 7 `OverCap`](https://stellar.expert/explorer/testnet/tx/c750deb5b1b08bd982ddc69a4647b8aaef2cbd818fb9834a09c1581748823d5a): a full payment no longer fits | 6437666, 15:19:49 |
| Step 4: a payment with a preview's token | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/479e69f318a773924f802ab6f41952256e0adeed366edfe889bf932bbaf98c16) | 6437667, 15:19:54 |

Two paths of the site that need time or Vercel were run on testnet by hand, the same day:

| What | Result |
|---|---|
| A payment sent again after its token expired | [refused, 19 `Expired`](https://stellar.expert/explorer/testnet/tx/6115a94ade08bda8851b78be1443c5bca85109268033edaa17b60ef15b8e21b8) |
| The path of a real preview deployment, with the test issuer in place of Vercel's token endpoint | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/25758adb62ab892b6a53e68530d69d253e0efb90c66e4e08720d0f12c069840e) |

### The recording

The [recording of the site](images/demo-site.webp) was made on 2026-12-25 from one more run of `npm run site`, on this account: [`CCNQH2JAWNWR7RVICLZQNLS5ZAEC7DUBTFGLLSAWK74ESZTTTSNLKHE6`](https://stellar.expert/explorer/testnet/contract/CCNQH2JAWNWR7RVICLZQNLS5ZAEC7DUBTFGLLSAWK74ESZTTTSNLKHE6). **Tokens come from the local test issuer**, not from Vercel.

| What | Result | Ledger, time (UTC) |
|---|---|---|
| Step 1: the server pays 1 test USDC | [paid](https://stellar.expert/explorer/testnet/tx/42a4dcf148112e4e7e858f961fa42b514627140e03a9205b32256ac58d4e9413) | 6440686, 19:31:29 |
| Step 2: payment without an identity token | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/8115a01a7fc12fc290cd6948c9632998f9416871eb108febd810a6a6b80ff4c7) | 6440688, 19:31:39 |
| Step 3: the payment of step 1, sent again as it was | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/2104af02f760b41782301d69ca9b66c155b62c9eda5287af6628202f96dad742) | 6440690, 19:31:49 |
| Step 4: a payment with a preview's token | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/53a0269968ccefe7aeade2bdd4ffe15eabda1c1927c57087f6b972dcc90fdc15) | 6440692, 19:31:59 |

The other results on those screens are simulations, not sent: the two calls signed with the fee key (`Error(Auth, InvalidAction)`), the two with a stolen function token (6 `UnknownRecipient`, 7 `OverCap`), the old token on a new payment (16 `WrongAudience`) and the same payment as step 4 with a production token from the test issuer (accepted).

## Live site

<!-- live-site -->
Made by `npm run deploy` on https://emptyenv-demo.vercel.app. **Tokens come from Vercel.** Each result was read back from the ledger, refusal code included.

- Account: [`CAYTSQRUJ4YWFZGDCH7OQEXPDVD4YY2KKJNIEWMQZ6GMRONGD4U53GD6`](https://stellar.expert/explorer/testnet/contract/CAYTSQRUJ4YWFZGDCH7OQEXPDVD4YY2KKJNIEWMQZ6GMRONGD4U53GD6)

| What | Result | Ledger, date and time (UTC) |
|---|---|---|
| The production deployment pays 1 test USDC | [paid](https://stellar.expert/explorer/testnet/tx/091ea1e916913288ef2929fdcc2255de107585f451cf04b78684c57e8ccd1e07) | 6470526, 2026-12-27 12:58:10 |
| A preview deployment asks for a new payment of 0.1 test USDC | [refused, 18 `WrongEnvironment`](https://stellar.expert/explorer/testnet/tx/cd48dda87d9f620a75ca8dfd2dfce8b47f38687cc69b85ecd2c61e6d8af21491) | 6470534, 2026-12-27 12:58:50 |
<!-- /live-site -->

### A visit to the live site

Made by a visit to the live site, on the same account, two minutes after the deployment: someone pressed the buttons of steps 1 to 3. **Tokens come from Vercel.** Account, amount, result and refusal code were read from the ledger the same day, and so were the issuer and the `production` environment in the tokens.

| What | Result | Ledger, date and time (UTC) |
|---|---|---|
| Step 1: the server pays 1 test USDC | [paid](https://stellar.expert/explorer/testnet/tx/8a1f367ea1a39e6c70e4977a2f3717761b02f51b318fe90afe53529d1d77e56d) | 6470560, 2026-12-27 13:01:00 |
| Step 2: payment of 0.1 test USDC without an identity token | [refused, 10 `MalformedToken`](https://stellar.expert/explorer/testnet/tx/8a46fd74cd86abc999c21798c20bbc1cf0e671cbe29dd7c30107c54528805b5b) | 6470561, 2026-12-27 13:01:05 |
| Step 3: the payment of step 1, sent again as it was, with the same token | [refused, 8 `Replayed`](https://stellar.expert/explorer/testnet/tx/18fb9e932af357ba986cf5c55063ec2be7fdfc87342e588b2b485abe042d0436) | 6470562, 2026-12-27 13:01:10 |

The page also showed these refusals. They are simulations, so the ledger keeps no trace of them:

| Call | Reason |
|---|---|
| Payment to the thief, and thief added to the recipients, both signed with the fee key | `Error(Auth, InvalidAction)` |
| With a function token, as a thief would use it: payment to the thief | 6 `UnknownRecipient` |
| With a function token, as a thief would use it: more than the daily cap | 7 `OverCap` |
| The old token on a new payment | 16 `WrongAudience` |

### The owner of the live account

The person who deployed the site reports having created its passkey and approved with it during the deployment. The command [tests that approval in simulation](../scripts/deploy/account.ts) before it puts money in the account, and sends nothing. So no transaction here shows a person's passkey: every pause and withdrawal in this file was approved by a virtual passkey or a software key.

## Contract code

Accounts are created from code already installed on testnet, so nobody needs Rust. To check it:

- **Build it:** `stellar contract build --locked` in `soroban/`, with the versions above, gives this hash on macOS and on the Linux of CI. CI compares its build with [`contracts/emptyenv_account.wasm`](../contracts/emptyenv_account.wasm), byte for byte.
- **Compare it:** `npm run demo` downloads the code of the account it created and hashes it.

If testnet was reset and no longer has the code, the demo installs that file first. The account command does it with `--wasm contracts/emptyenv_account.wasm`.

### Keep it alive

Code on the ledger has an expiry. It was extended on 2026-12-25 by 180 days, the most the network allows, to ledger 9547109, around 2027-06-23: [transaction](https://stellar.expert/explorer/testnet/tx/bbfe4e5d8c603d360f9067586fa53b0e90fd950ca0c5fecf1eb26dd03dc00985), 54.1 test XLM. After that date the code is archived, not deleted. Since protocol 23 a transaction can restore what it uses ([CAP-0066](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0066.md)); this has not been tried with this code.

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

- **With a real Vercel token**, 1,306 bytes, the [first payment](https://stellar.expert/explorer/testnet/tx/091ea1e916913288ef2929fdcc2255de107585f451cf04b78684c57e8ccd1e07) of the live site cost 0.0150 XLM and the [next one](https://stellar.expert/explorer/testnet/tx/8a1f367ea1a39e6c70e4977a2f3717761b02f51b318fe90afe53529d1d77e56d) 0.0025. The other figures come from test tokens. 4096 bytes is the most the contract accepts. [This payment](https://stellar.expert/explorer/testnet/tx/eb080450719849d2b2056721274a064eb921b5bc4fa05bfbbc97a69519d1c6da) measured the longer one.
- With test tokens, the first payment cost 0.0149 XLM, more than the next ones.
- Uploading the code cost 2.2 XLM, once for all accounts. Deploying an account cost 0.14 XLM.
- Instructions and sizes come from the simulation, fees from the ledger. Limits were read from the network the same day.
