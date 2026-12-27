# Roadmap

Who builds what, and when, until the Stellar Hacks: Full Orbit submission. Every agent picks its task here and works only on it.

Last updated: 2026-12-27. All times are Europe/Paris (UTC+1). Days are targets.

## Who is who
| Person | Role | Time zone | Owns (folders) |
|--------|------|-----------|----------------|
| enzoblain | Decisions, device tests, accounts, submission | Europe/Paris | everything |

## Milestones
| When | Milestone |
|------|-----------|
| Dec 25 | T1: spike ready, provisional choice of OIDC |
| As soon as possible (target was before Dec 27) | T4c, first step: riskiest assumption tested live, go or no-go. Deployment ready, live run planned, not done |
| Dec 28 | End-to-end demo on testnet |
| Dec 29, 09:00 | Crunch start |
| Dec 29, 20:30 | Merge freeze |
| Dec 29, 21:00 | Submission deadline |

## Shared groundwork (blocks everything else)
| # | Task | When | Depends on | Branch | Files | Done when | Status |
|---|------|------|------------|--------|-------|-----------|--------|
| T1 | Repository skeleton, CI, and a ready-to-deploy Vercel token spike: custom audience, length, expiry, re-exchange of an exchanged token (hard) | Dec 25 | — | `feat/skeleton` | /, spike/ | docs/token-spike.md gives the documented answer to each question, marks the live one pending, and makes a provisional choice; spike tests pass in CI; no token in the repository | ✅ |
| T1b | Live Vercel token result: merged into T4c, whose command measures it first | — | — | — | — | See T4c | ➡️ T4c |

## Track A — build · enzoblain, single account
Features, each merged into `main` when finished: `feature/account` (T2, T3); `feature/demo` (T4, T4b, T4c, T5). T1 and T6 go straight to `main`.

| # | Task | When | Depends on | Branch | Files | Done when | Status |
|---|------|------|------------|--------|-------|-----------|--------|
| T2 | Smart account contract, built against a local test issuer (and announced as such) until T1b: token or KMS signature check, caps, allow list, kill switch, key rotation (hard) | Dec 26 | T1 | `feat/account-contract` | soroban/, contracts/, docs/ | Tests refuse: wrong project, preview, replay, other call, expired token, over cap, unknown recipient, duplicate or malformed JSON claims, bad padding. Interface in docs/api.md, evidence in docs/testnet.md, shared hashes in contracts/ | ✅ |
| T3 | SDK `vercelSigner` and account creation command (hard) | Dec 27 | T2 | `feat/account-sdk` | sdk/, cli/, docs/ | A sample function replaces Keypair.fromSecret with one line and pays on testnet. Usage in docs/sdk.md, evidence in docs/testnet.md; tokens from the test issuer until T1b | ✅ |
| T4 | **UI** Demo site, built and verified locally with the test issuer: payout, thief button, replay and preview refusals (hard) | Dec 25 | T3 | `feat/demo-site` | demo/, docs/ | `npm run site` pays and shows each refusal with a transaction or simulation result; the page states what the fee key can do; it only ever prints test values; UI skills from docs/agents/ui.md applied, ux-audit clean. See [demo-site.md](demo-site.md) | ✅ |
| T4b | One-command deployment of the spike and the site, dry-run tested | Dec 26 | T4 | `feat/demo-deploy` | scripts/, cli/, demo/, spike/, docs/ | One command prepares the account and deploys both; its dry run shows every step without a Vercel account; it follows [what a deployment needs](demo-site.md#what-a-deployment-needs). `npm run deploy`, see [deploy.md](deploy.md); never run against the real Vercel | ✅ |
| T4c | Live run of [`npm run deploy`](deploy.md): token result (was T1b), go or no-go on OIDC, live site, recorded refusal of a real preview token | as soon as unblocked | T4b, the user's Vercel sign-in and passkey | `docs/demo-live` | demo/recorded.json, docs/, README.md | docs/token-spike.md links the measured facts and the choice is final; the live site pays with Vercel tokens; its link is in the README; the preview refusal in `demo/recorded.json` comes from Vercel; the spike project is deleted; the [sentences written before the live run](#sentences-to-update-after-the-live-run-t4c) are updated | ⬜ deployment ready, live run planned, not done |
| T5 | Local replay with test tokens and one-command demo (hard) | Dec 28 | T2 | `feat/demo-replay` | scripts/, contracts/, docs/ | A clean clone replays every case with a test issuer and says so: `npm run demo`, evidence in docs/testnet.md | ✅ |

## Assembly and submission
| # | Task | When | Depends on | Branch | Files | Done when | Status |
|---|------|------|------------|--------|-------|-----------|--------|
| T6 | README, limits, comparison with Nilkey and Vercel KMS, [submission text](submission.md). The live link moved to T4c: the site is not online | Dec 28 | T4, T5 | `docs/submission` | README.md, docs/ | Every claim links to a file or a transaction; a clean clone runs with one command; a final `vectorlab-ux-skills:ux-audit` of every screen has no open finding | ✅ without a live link |
| T7 | Reproducible count of how common the problem is | Dec 25 | T6 | `docs/problem-count` | scripts/count/, docs/, README.md | [problem.md](problem.md) gives the queries, rule, sample, an AI agent's reading of matches and limits; one sentence in the README and the submission text links to it; the rule is tested in CI | ✅ |
| T8 | A short recording of the demo site for readers who install nothing | Dec 25 | T6 | `docs/site-recording` | docs/images/, README.md, docs/ | An animated image of the real local site under 5 MB shows a payment then the refusals with captions, says it is not a run on Vercel, and is in the README and linked from the submission text | ✅ |
| T9 | Last wording fixes from a strict review, and the recording made again with its transactions written down | Dec 25 | T8 | #14 | README.md, docs/, demo/components/demo.tsx | No claim on refusals, the one-line change, the count or the test tokens goes further than its proof; the recording matches the site and [testnet.md](testnet.md#the-recording) lists its transactions | ✅ |
| T10 | Repository rules brought up to the current templates and to the repository as it is | Dec 26 | T9 | `docs/agent-rules` | CLAUDE.md, docs/ | `docs/agents/` matches the templates, repository rules kept; `CLAUDE.md` lists the real folders and commands; no personal path in any file | ✅ |
| T11 | Official test vectors for the hand-written RSA verification, and its limits written down | Dec 26 | T10 | `test/rsa-vectors` | soroban/, README.md, docs/ | 275 vectors, 257 from Wycheproof and 18 from NIST, run in CI, which fails if their number changes; the contract's code is unchanged; the limits say that the verification is written by hand and not audited; the advisories left in `soroban/` are explained in [architecture.md](architecture.md#limits) | ✅ |
| T12 | Two long SDK files split by responsibility, with no change of behavior | Dec 26 | T11 | `refactor/sdk-split` | sdk/, README.md, docs/ | No SDK source file is over 300 lines and no test file over 500; public types, messages, saved payments and network requests are the same; payments saved before the split are restored by a test | ✅ |
| T13 | Two long files of the account command split by responsibility, with no change of behavior | Dec 26 | T12 | `refactor/cli-split` | cli/, sdk/test/, scripts/, demo/local/, docs/ | No source file of `cli/` is over 300 lines; commands, options, help, messages, exit codes, files written and network requests are the same; a transfer left pending by the old code is recognized by the new one; an SDK test covers a payment resumed after the fee key had no account | ✅ |
| T14 | The account command tested from its options to the ledger, and its last duplicates removed | Dec 26 | T13 | `test/cli-commands` | cli/, scripts/, demo/, docs/ | On a network in memory, tests check the calls of each command, with argument types compared to those the contract's code declares, what the owner is shown, what `create` asks for and saves, and what is refused before any approval; a test that reaches a real network or opens a browser fails; the pull request lists the faults injected in `cli/src` and those not caught; balances and explorer addresses have one source; commands, messages and stored formats are the same | ✅ |
| T15 | The demo and deployment scripts split by responsibility, with no change of behavior, and an unstable test fixed | Dec 26 | T14 | `refactor/scripts-split` | scripts/, cli/test/, demo/test/, README.md, docs/ | No source file of `scripts/` is over 300 lines and no test file over 500; both testnets in memory share the contract's side; a deployment stopped at any point by the old code is continued by the new one, and the reverse, with the same requests, saves and messages; the Ctrl+C test no longer reads a half-written file; the pull request lists the faults injected and those not caught | ✅ |
| T16 | The deployment compared with the real Vercel CLI, API and documentation before its first run | Dec 26 | T15 | `fix/deploy-cli-check` | scripts/, docs/ | Every command, option, answer and exit code used is found in the source of the pinned CLI, and every request in the API description; the fake CLI answers like the real one and refuses what it refuses; a lost session, a missing connection, a failed build and a protected production address are each named; the install and the build succeed from only the uploaded files; what only a real run can tell is listed | ✅ |
| T17 | What third parties already measured or documented, a sourced problem, a comparison table and a README whose first screen is enough | Dec 26 | T16 | `docs/sourced-claims` | README.md, docs/ | Every figure and statement about others links to a source read for this task; third-party measurements are named as such and dated; [comparison.md](comparison.md) gives the source of each cell; the README is not longer than before; [problem.md](problem.md#other-evidence) says that the evidence of demand is weak; the list below matches the new wording | ✅ |
| T18 | Two long files of the contract split by responsibility, with the same compiled bytes, and file sizes checked in CI | Dec 26 | T17 | `refactor/contract-split` | soroban/, .github/, docs/ | No source file of `soroban/` is over 300 lines; the build gives the bytes of `contracts/emptyenv_account.wasm` on macOS and Linux; the contract's tests are the same; the `file-size` job is required by `ci`, passes on the whole repository without an exception, and fails on a source file of 301 lines and a test file of 501 | ✅ |
| T19 | An account that is not lost when the network drops during its creation, and a passkey page that also opens in a container | Dec 26 | T18 | `fix/account-creation-recovery` | cli/, docs/, test commands | With the network cut after, during and before the creation, the command says whether an account exists and how to continue, and its address and passkey are saved before the transaction leaves; the passkey page holds one port on both 127.0.0.1 and ::1, so that no other program answers for `localhost`, works without IPv6, and creates and uses a passkey in Chrome; a test that hangs fails after three minutes | ✅ |
| T20 | Tests for limits that could change unnoticed: when a payment may be made again, and what the constructor refuses | Dec 27 | T19 | `test/time-limits-and-constructor` | sdk/test/, soroban/src/test/, .githooks/, README.md, docs/ | Both sides of each limit are tested and fail when the limit moves; the contract's bytes are unchanged; the README names the RPC server's effect on a signature's lifetime; the hook also scans files with a NUL byte and lines that start with `++` | ✅ |
| T21 | Three copies removed from the deployment, the demo and the site, with the same behavior | Dec 27 | T19 | `refactor/shared-setup-and-plan` | scripts/, demo/, sdk/, docs/ | The plan of `npm run deploy -- --dry-run` takes its paths and amounts from what the run uses, keeps its text, and a test fails if a command, a request or an amount differs from a run on the fakes; the demo and the local site create their test account with one function; reading a token's proof exists once and the exports of `emptyenv` are the same; full runs and resumed runs on the fakes give the same calls, messages and saved state as before | ✅ |
| T22 | Answers to what a first-time reader could not find: for whom, why Stellar, why not KMS, the reason of each refusal, who in a team can pay, and a second KMS route | Dec 27 | T21 | `docs/reader-questions` | README.md, docs/ | Each answer is checked in the code or at its source, and is the same in the README and the [submission text](submission.md); the README is not longer than before; what Vercel KMS documents and leaves out is in [architecture.md](architecture.md#switching-to-vercel-kms), as untested; the state of T4c and the list below are accurate | ✅ |
| T23 | Gaps found by a first-time reader: who can be paid cannot be checked, a stuck RPC server is waited for without end, and the site never mentions the owner | Dec 27 | T22 | `fix/reader-findings` | cli/, sdk/, demo/, docs/ | `status --recipient` answers yes or no from the contract and refuses a wrong address; with a server whose ledger no longer changes, `submit` and `settle` end as `uncertain` with `retry: 'same'` after four minutes, and a network that advances is waited for as before; the page shows the emergency stop with its recorded transaction and says what a stolen passkey can do, without overflow at 320 and 1280 px | ✅ |
| T24 | Gaps in the tests found by a simulated judge: a refusal believed too early, storage that nobody renews, a conversion written several times, and a test browser chosen silently | Dec 27 | T23 | `test/judge-gaps` | sdk/, cli/, scripts/, demo/test/, soroban/src/test/, docs/ | Each condition of `usage.ts` and `authorized-call.ts`, and each storage write and renewal of the contract, was broken one at a time: a test fails, or the pull request says why the fault changes nothing; the contract's bytes are unchanged; outside `spike/`, `toHex` of `emptyenv` writes every `Uint8Array` in hexadecimal; only the hashes and random bytes of `node:crypto` use Node's own; the tests name the browser they use or why they are skipped | ✅ |

### Sentences to update after the live run (T4c)

Each of these is true only until Vercel has been measured. `npm run deploy` rewrites by itself the live result in `token-spike.md`, the *Live site* block of `testnet.md` and the payment and preview entries of `demo/recorded.json`.

| File | What to update |
|---|---|
| [README](../README.md) | "not yet run on Vercel" in the first paragraph; add the live link under the diagram; "Three proofs ... with test tokens" (add live transactions); "State"; "The open question" (our result replaces it, Kilo's stays as a source); "Recorded run" (local site, test issuer); "Claims and proof" says test tokens; in "Limits", "should not be enough to pay" (`vercel env pull`), the lifetime, the build token, the quota and "would publish"; in "Similar projects", "test tokens so far", "the live proof that we lack" (Nilkey) and the KMS paragraph; "Unfinished, and next" |
| [submission.md](submission.md) | "Status" and "The open question", "Demo" (live link, the recorded run), "Similar projects" ("test tokens so far", "the live proof that we lack", the KMS paragraph), "Limits" (`vercel env pull`, lifetime, build token, quota, "would publish"), "Unfinished", the criteria table |
| [comparison.md](comparison.md) | "So far with test tokens only"; Nilkey "is ahead on live proof"; "nothing has run on Vercel yet" |
| [architecture.md](architecture.md) | "The site is not deployed yet"; "has never seen a token signed by Vercel"; "we have not measured it yet" in "Who can do what"; "Switching to Vercel KMS" (keep or remove, both routes); in "Limits", "We have not measured it on Vercel" (`vercel env pull`), "We have not measured it" (lifetime), "We have not verified it on Vercel" (build token) and the quota |
| [demo-site.md](demo-site.md) | "It is not deployed yet"; "It has never run against the real Vercel" |
| [deploy.md](deploy.md) | "It has never run against the real Vercel"; "Not verified on Vercel" |
| [sdk.md](sdk.md) | "Nothing here has run on Vercel yet"; "We have not measured ours" (quota) |
| [testnet.md](testnet.md) | "The size of a real Vercel token is not known yet" |
| [token-spike.md](token-spike.md) | "Provisional choice"; "That a real team's tokens are signed by them is unverified"; "Measured by a third party" (compare with our result); the second KMS route, "documented and untested"; "Until the live result, ..." |

The comment on `MAX_TOKEN` in `soroban/src/verifier/token.rs` also calls the length unmeasured; change it only if the contract is rebuilt.

## Crunch mode (from Dec 29, 09:00)
- Only demo-path fixes on `hotfix/...` branches; merge freeze at 20:30; submission at 21:00.

## Interface tasks
Tasks marked **UI** follow [docs/agents/ui.md](agents/ui.md). Load these skills with the Skill tool before writing code: `vectorlab-ux-skills:defaults`, `vectorlab-ux-skills:anti-slop`, `ui-ux-behaves:ui-ux`, plus the ones listed there for the component. Load `vectorlab-ux-skills:page-patterns` before any new page. Run `vectorlab-ux-skills:ux-audit` before opening the pull request.

## Parallel-work rules
- One root folder per component. Smart contracts live in `soroban/`; `contracts/` holds the built contract and the example data exchanged between components, tested from both sides.
- The task that creates a component adds its CI job in the same pull request and lists it in the `needs` of the final `ci` job.
- One task = one session, in its own worktree.
- Two tasks run at the same time only if their files do not overlap.
- Contract interfaces are fixed by the contract task; changing one afterwards means updating every task that depends on it first.
- When a task changes status, update its row here in the same pull request.

## If we fall behind
Cut in this order: visual polish, secondary screens, then any case that is not in the demo script. Never cut the one-command launch, the refusal tests or the written limits.
