# How many repositories ask for a Stellar secret key in an environment variable?

Run on 2026-12-25. Of 1,500 public repositories drawn at random from those matching a search for "stellar" or "soroban", **133 (8.9%, 95% interval 7.5% to 10.4%) ask for a Stellar secret key in an environment variable.** An AI agent read 50 matches of an earlier run from short masked excerpts, with no human check: it took 30 for a server or an unattended service, and only **6 clearly for a server that pays**. Account balances were not looked at.

This count does **not** show that many servers hold a key to real money, and must not be quoted as if it did. What other sources say, and do not say: [other evidence](#other-evidence).

## Reproduce it

Node 24 or later, and a GitHub token. The script only reads GitHub, keeps everything in memory and prints totals. It waits out GitHub's rate limits: count on 30 minutes to an hour.

```bash
GITHUB_TOKEN="$(gh auth token)" node scripts/count/main.ts
```

`--review 50` also prints links to 50 random matches, to read them again. Code: [`scripts/count/`](../scripts/count/).

## Method

- **Population:** 21,978 repositories returned by GitHub's repository search for these two queries, forks excluded:
  - `stellar in:name,description,topics created:2025-12-01..2026-11-30`
  - `soroban in:name,description,topics created:2025-12-01..2026-11-30`
- **Sample:** the 1,500 whose SHA-256 of `1:<repository id>` is smallest (seed 1). 59 were gone, empty or blocked and count as not asking.
- **Files read:** READMEs and environment templates (`.env.example`, `.env.sample`, `env.example` and the like) in any folder, at most 12 per repository and none over 300 kB, never a real `.env`. Anything GitHub refuses without saying the repository is gone, empty or blocked stops the run.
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

### Earlier runs

The matching rule is the same in all three runs; it was not changed after seeing results. Same seed and creation dates each time.

| Run | What differed | Ask for a key |
|---|---|---|
| 1 | The sample was a seeded shuffle of the population, so that one repository appearing or disappearing drew a different sample | 141 of 1,500 (9.4%) |
| 2 | The sample became the repositories with the smallest hash, which barely moves. A refused or oversized file was skipped without being counted | 133 of 1,500 (8.9%) |
| 3, reported here | Unread files are counted, and an unknown refusal from GitHub stops the run | 133 of 1,500 (8.9%) |

## Result

| | Repositories |
|---|---|
| Ask for a Stellar secret key | 133 of 1,500 (8.9%) |
| in an environment template | 96 |
| in a README only | 37 |
| Of those, with a sign of Vercel | 51 of 133 (38.3%, 30.5% to 46.8%) |
| Sign of Vercel in the whole sample | 265 of 1,500 (17.7%) |

What run 3 did not read:

| | Count |
|---|---|
| Incomplete search pages | 0 |
| Repositories gone, empty or blocked | 59 |
| File lists truncated by GitHub | 0 |
| Files refused by GitHub | 0 |
| Files over 300 kB | 0 |
| Files past the 12 of a repository | 875 |
| Repositories counted as not asking although partly read | 17 |

A sign of Vercel is a `vercel.json` or `.vercelignore` file, or the word "Vercel" in a README. It does not say that the key is on Vercel: often only a website is.

Most frequent names: `STELLAR_SECRET_KEY` (26 repositories), `ADMIN_SECRET_KEY` (12), `ADMIN_SECRET` (8), `DEPLOYER_SECRET` and `DEPLOYER_SECRET_KEY` (7 each).

## Reading of 50 matches

An AI coding agent, the one that wrote the script, read 50 matches drawn at random from run 2, from a few masked lines around each variable and the introduction of the README, not from the code. **No person checked its judgement.** Run 2 kept no list of its matches, and neither did run 3, so it cannot be verified that these 50 are matches of run 3. Run 3 gives the same totals as run 2, which makes the same 50 likely, not certain.

| What the key is for, as the agent judged it | Matches |
|---|---|
| A server that spends or releases money with it | 6 |
| A server or unattended service that signs something else or only pays fees: oracle, keeper, admin calls, record anchoring, sign-in challenges, fee sponsor | 24 |
| Deployment, scripts, tests, command-line tools, examples only | 12 |
| Not clear from what was read, or not a server | 8 |
| Not a Stellar secret key (false positive) | 0 |

- **False positives:** none seen in 50, which still allows about 7% (95% upper bound). This says whether the repository holds such a variable name, on excerpts only.
- **A server that pays:** 6 of 50 (12%, 95% interval 5.6% to 23.8%). With all 8 unclear ones, 14 of 50 (28%, 17.5% to 41.7%). Applied to the 8.9% of run 3, that is 1.1% to 2.5% of the sampled repositories; counting the uncertainty of the two shares of 50, about 0.5% to 3.7%; counting that of the sample as well, about 0.4% to 4.3%. These are products of bounds, a rough range and not a proper interval.
- **Real money:** balances were not looked at.

## Other evidence

Read on 2026-12-26. **None of it shows demand for Emptyenv:** it has no user, and we found no direct request for it.

**Official guides that put a paying key in a variable.** They show the habit, not Vercel apps: read again on 2026-12-27, neither page mentions Vercel. The quickstart runs two Node programs on your computer, and the platform's page gives settings for Kubernetes or a Docker container. We have not tried Emptyenv with either.

- Stellar's [x402 quickstart](https://developers.stellar.org/docs/build/agentic-payments/x402/quickstart-guide) reads the payer's key from `STELLAR_PRIVATE_KEY` in `.env`. It warns that a secret key gives full access, and keeps `.env` files for hot wallets on testnet.
- The Stellar Disbursement Platform is configured with [`DISTRIBUTION_SEED`](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/configuring-sdp), the private key of the host's distribution account. Payments through the platform reached $4.5 million in the third quarter of 2026, over 13,484 payments ([Blockworks report](https://blockworks.com/api/investor-report/stellar-token-holder-report-q3-2026/pdf), page 13). The report does not say how these organizations keep their keys.

**Environment variables that were read by attackers.** Neither report names a Stellar key.

- **Vercel, April 2026:** an attacker inside Vercel's systems [decrypted variables not marked "sensitive"](https://vercel.com/kb/bulletin/vercel-april-2026-security-incident) of a limited group of customers. Vercel's advice includes marking secrets as sensitive, which also protects them from being read back.
- **React2Shell:** CloudSEK [reported on 2026-11-30](https://www.cloudsek.com/blog/react2keys-react2shell-ai-powered-credential-theft) one campaign that took over 50,000 credentials from more than 19,000 victims, by its own count, from environment variables and secret files. The attacker ran code on the servers. With Emptyenv such an attacker could still pay within the rules: there would only be no permanent key to take away.

**Signs that the market is small.** One author who read the ledger [found 398 x402 payments on Stellar](https://fizzl.eu/research/x402-stellar-payments-october-2026/), worth $3.93 in all, from 13 August to 26 October 2026. We found no figure on how many Stellar developers use Vercel.

## Limits

- **One reader, an AI, short excerpts, no human check.** It also wrote the script it was judging.
- **"stellar" is not only the Stellar network.** The search also returns astronomy projects, games, names such as `stellar-burgers` and others. A separate AI reviewer sorted by keywords the 207 results of the `stellar` query alone, over three days that it picked: about 53 were clearly something else, 51 clearly the Stellar network, and it could not tell for the rest. That gives an order of magnitude: it is not a random sample and says nothing about the `soroban` query. So the 8.9% is a share of search results, not of Stellar projects, and what it would be among Stellar projects alone was not measured.
- **A lower bound for the names:** a plain `SECRET_KEY` or `PRIVATE_KEY` is left out, because it often belongs to a web framework or another chain. A key read by code but written in no README or template is missed.
- **A known false positive of the rule:** a line that names a variable counts even if it says the variable is never needed. The rule was not changed after seeing the results.
- **Some files were not read:** 875 files past the 12 per repository. 17 repositories counted as not asking were only partly read; had all of them asked, the figure would be 150 of 1,500 (10.0%).
- **Not only apps:** the results hold contracts, libraries, course exercises and hackathon entries.
- **Public code only.** It says nothing about private repositories.
- **The figures move:** repositories are renamed, deleted or edited, and GitHub's search is not exhaustive. A later run gives close but not identical numbers.
