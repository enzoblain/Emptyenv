# Demo site

One page that pays from an Emptyenv account, then attacks it. Code: [`demo/`](../demo). It is **not deployed yet**: every run so far used the [local test issuer](sdk.md#local-test-issuer), and the page says so.

## Run it

```bash
npm run site
```

It needs Node 24 and no key, account or Rust. It makes a new account on testnet, buys 30.5 of Circle's test USDC on testnet's exchange, builds the site and serves it on http://localhost:3219. Another port: `PORT=3220 npm run site`.

- Keys are made for the run and live in memory only.
- If nobody sells test USDC, the site pays test XLM and says so.

## What each step does

| Step | On the ledger | In simulation |
|---|---|---|
| 1. Receive a payment | 1 test USDC to the visitor wallet | |
| 2. Be the thief | a payment without a token, refused | the fee key signs a payment, then a new recipient; a stolen function token pays the thief, then more than the cap |
| 3. Replay an old token | the latest payment sent again as it was, refused | its token on a new payment |
| 4. Ask from a preview deployment | a payment with a preview's token, refused | the same payment with production's token, accepted |

The attempts of steps 2 and 4, and the second one of step 3, are for 0.1 instead of 1: see [the daily cap](#the-daily-cap).

- **The visitor does not choose the address.** The account only pays addresses its owner approved, so the site pays one wallet approved for visitors. The page says so. Opening the list to any address would remove the protection that it shows.
- **Step 2 lists every variable the server has**, read when asked. Public values are shown. For secrets the page gives the length, never a part of the value, and what a thief could do with them.
- **Step 3 looks for a payment of the last day** in the ledger's events. If there is none, it asks for one. Its first attempt repeats a payment of 1, so once the cap has no room for 1 the account answers `OverCap` instead of `Replayed`. The page says why.
- **Step 4 on the live site shows a recorded transaction.** Production cannot get a preview's token, and visitors cannot open a preview: Vercel asks for a sign-in. A preview deployment of the site shows only this step, and really sends the payment.

## How it is protected

| Risk | Answer |
|---|---|
| A caller chooses the call | No route takes an amount, an address or a call. Both are fixed in [`stage.ts`](../demo/lib/server/stage.ts). |
| Double click, retry, reload | The payment is authorized once, encrypted, and kept by the browser. Sending it again never pays twice, on any instance of the server. |
| Someone uses up the money | The contract's daily cap is the hard limit. One visitor gets 3 payments in ten minutes and 5 in 24 hours. |
| Visitors use up the cap | Step 1 closes until midnight UTC and shows its recorded payment. Steps 2 to 4 [keep working](#the-daily-cap). |
| Someone uses up the fee key | At most 9 attacks per visitor in ten minutes. Nothing is sent below 5 XLM, and the page names the fee key as the reason, also for a payment already authorized. |
| Calls from other sites | Refused, from the `Sec-Fetch-Site` header. |
| Secrets in answers, logs or the browser | Unknown errors become a fixed sentence and only their kind is logged. Tests look for keys and tokens in every answer, in the logs, in the page and in the browser's files. |
| Test tokens taken for real ones | Vercel's tokens are the default. The test issuer needs `DEMO_TOKENS=test-issuer`, is refused on Vercel, and shows a banner. |

### The daily cap

The contract checks the cap before the token. If the cap were full, a thief would be refused for the cap, which proves nothing about his token.

So **the cap must not be a whole number**. Every payment is exactly 1, so with a cap of 10.5 the contract never lets visitors take the last 0.5, however many payments are held or sent at once. The attacks ask for 0.1, are refused, and spend nothing. The money in the account follows the same rule. If the cap is used to the last unit all the same, steps 2 to 4 say so at once and point to the recorded results.

### What remains possible

- **Closing step 1 for the day.** The counters live in the memory of one server instance: several instances count separately, and a restart forgets. Someone with many addresses, or who waits for restarts, can still take every payment of the day. With a cap of 200.5 that takes 40 visitors at the limit of 5.
- **Blocking everyone for ten minutes:** all visitors together get 20 payments and 60 attacks per instance in that time.
- **Visitors behind one address** share its limits. An IPv6 network (/64) counts as one address.

To open step 1 again before midnight UTC, the owner raises the cap with the passkey: `npm run emptyenv -- set-cap --cap 400.5`. For a stricter limit across instances, add a rate limit in the firewall settings of the Vercel project.

## Old results

Testnet's RPC servers forget transactions after about seven days. The page shows four recorded transactions with their date and issuer, from [`demo/recorded.json`](../demo/recorded.json), and the same are in [testnet evidence](testnet.md#demo-site). The links work until testnet is reset.

## What a deployment needs

For roadmap tasks T4b and T4c. Nothing here has been tried on Vercel.

1. **An account that trusts Vercel**, created with `npm run emptyenv -- create --project prj_... --team ... --token USDC:<issuer> --cap 200.5 --recipient G...`, and funded with several days of cap plus 0.5, for example 601.5. [Neither may be a whole number](#the-daily-cap). The issuer's public address is `USDC` in [`demo/local/setup.ts`](../demo/local/setup.ts). The fee key and the visitor wallet need a USDC trustline first: `buyUsdc` in the same file makes both and buys the USDC. The balance should stay above the cap plus 0.1, or the "more than the daily cap" attempt is left out.
2. **A Vercel project** with Root Directory `demo`, files outside it included, Node 24 and OIDC enabled. Installing at the root builds the SDK.
3. **Variables**, for production and preview: `EMPTYENV_ACCOUNT_ID`, `DEMO_RECIPIENT`, `FEE_PAYER_SECRET_KEY`. Never `DEMO_TOKENS` or `EMPTYENV_TEST_ISSUER_KEY`.
4. **One preview deployment, made by hand.** Pushed branches deploy nothing: [`demo/vercel.json`](../demo/vercel.json) turns that off for every branch but `main`, to save the daily quota. That setting is about commits, so the preview comes from the Vercel CLI: `vercel deploy`, without `--prod`, at the root of the repository linked to the project. Production must exist first: [Vercel makes the first deployment of a project a production one](https://vercel.com/docs/cli/deploy#prod), even without `--prod`.
5. **The refusal of a real preview:** make one payment on production, open the preview deployment (signed in), press "Pay from a preview deployment", and add the transaction to `demo/recorded.json` with `"step": "preview"` and `"tokens": "Vercel"`, and to `docs/testnet.md`. The live page then shows it in step 4. The preview copies the resources of a production payment of the last day, so the order matters.
6. **Time:** the routes ask for up to 60 seconds (`maxDuration`).
