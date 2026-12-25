# How common is a Stellar secret key in an environment variable?

Run on 2026-12-25. In a random sample of 1,500 public repositories related to Stellar, **133 (8.9%, 95% interval 7.5% to 10.4%) ask for a Stellar secret key in an environment variable.** In a hand check of 50 of them, 30 were a server or an unattended service, and only **6 clearly a server that pays**. None showed that the account holds real money.

So asking for such a key is common. This count does **not** show that many servers hold a key to real money, and must not be quoted as if it did.

## Reproduce it

Node 24 or later, and a GitHub token. The script only reads GitHub, keeps everything in memory and prints totals. It waits out GitHub's rate limits: count on 30 minutes to an hour.

```bash
GITHUB_TOKEN="$(gh auth token)" node scripts/count/main.ts
```

`--review 50` also prints links to 50 random matches, to redo the hand check. Code: [`scripts/count/`](../scripts/count/).

## Method

- **Population:** 21,978 repositories returned by GitHub's repository search for these two queries, forks excluded:
  - `stellar in:name,description,topics created:2025-12-01..2026-11-30`
  - `soroban in:name,description,topics created:2025-12-01..2026-11-30`
- **Sample:** the 1,500 whose SHA-256 of `1:<repository id>` is smallest (seed 1). 59 were empty or gone and count as not asking.
- **Files read:** READMEs and environment templates (`.env.example`, `.env.sample`, `env.example` and the like) in any folder, at most 12 per repository, never a real `.env`.
- **Rule:** the repository matches if one of these files writes a variable as `NAME=` at the start of a line, or, in a README only, as `process.env.NAME`, a table row or a list item, and the name matches

```
(STELLAR|SOROBAN|HORIZON).*(SECRET|PRIVATE_KEY|SEED)|(SECRET|PRIVATE_KEY|SEED).*(STELLAR|SOROBAN|HORIZON)
```

or

```
(^|_)(ADMIN|SERVER|BACKEND|SOURCE|SIGNER|SPONSOR|ISSUER|DISTRIBUTOR|DISTRIBUTION|TREASURY|FUNDER|FUNDING|PAYER|PAYOUT|ESCROW|PLATFORM|MASTER|DEPLOYER|RELAYER|FAUCET|OPERATOR|ORACLE|KEEPER|MERCHANT|WALLET)_SECRET(_KEY|_SEED)?(_|$)
```

and not

```
WEBHOOK|JWT|SESSION|CLIENT_SECRET|API_SECRET|SECRET_MANAGER|ENCRYPT|SECRETS?_(NAME|ARN|PATH|ID|FILE)$
```

The exact expressions are in [`rule.ts`](../scripts/count/rule.ts), tested in CI, and the script prints them.

## Result

| | Repositories |
|---|---|
| Ask for a Stellar secret key | 133 of 1,500 (8.9%) |
| in an environment template | 96 |
| in a README only | 37 |
| Of those, with a sign of Vercel | 51 of 133 (38.3%, 30.5% to 46.8%) |
| Sign of Vercel in the whole sample | 265 of 1,500 (17.7%) |

A sign of Vercel is a `vercel.json` or `.vercelignore` file, or the word "Vercel" in a README. It does not say that the key is on Vercel: often only a website is.

Most frequent names: `STELLAR_SECRET_KEY` (26 repositories), `ADMIN_SECRET_KEY` (12), `ADMIN_SECRET` (8), `DEPLOYER_SECRET` and `DEPLOYER_SECRET_KEY` (7 each).

## Hand check

50 matches drawn at random with the same seed.

| What the key is for | Matches |
|---|---|
| A server that spends or releases money with it | 6 |
| A server or unattended service that signs something else or only pays fees: oracle, keeper, admin calls, record anchoring, sign-in challenges, fee sponsor | 24 |
| Deployment, scripts, tests, command-line tools, examples only | 12 |
| Not clear from what was read, or not a server | 8 |
| Not a Stellar secret key (false positive) | 0 |

- **False positives:** none of 50, which still allows about 7% (95% upper bound).
- **A server that pays:** 6 of 50 (12%, 6% to 24%). If all 8 unclear ones were added, 14 of 50 (28%). Applied to the sample, that is roughly 1% to 2.5% of Stellar repositories, a rough figure from a small check.
- **Real money:** the check did not look for balances. The projects read are testnet projects or do not show otherwise.

## Limits

- **One reader, short excerpts.** An AI coding agent judged each match from the lines around the variable and the introduction, not from the code. Nobody else checked.
- **A lower bound for the names:** a plain `SECRET_KEY` or `PRIVATE_KEY` is left out, because it often belongs to a web framework or another chain. A key read by code but written in no README or template is missed.
- **Not only apps:** the population holds contracts, libraries, course exercises and hackathon entries, and some projects that use "stellar" in another sense.
- **Public code only.** It says nothing about private repositories, where apps with real money are more likely.
- **The figures move:** repositories are renamed, deleted or edited, and GitHub's search is not exhaustive. A later run gives close but not identical numbers.
