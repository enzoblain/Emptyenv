# Emptyenv

Pay from your Vercel app on Stellar with no key to the money on the server.

Built for **Stellar Hacks: Full Orbit** (submission deadline: 2026-12-29 21:00 Europe/Paris (UTC+1)), targeting: Open track (single track).

## Project context

- **Project note** (Obsidian vault, in French): `~/Obsidian/Hackathons/Événements/2026-12-29 Stellar Hacks Full Orbit 4/Projet.md`. Scope, plan, demo script, submission checklist, decision log. When your work decides something about scope, stack, architecture, tracks or way of working, add a French line to its decision log (`- YYYY-MM-DD — décision — raison`, with the PR number) and update the part of the plan it changes. It is outside the repository: nothing to commit.
- **Roadmap**: [`docs/roadmap.md`](docs/roadmap.md), the task breakdown. Work only on your task; update its row in your own pull request.
- **Detailed rules**, read only when your task needs them:

| Read | When your task... |
|---|---|
| [`docs/agents/secrets.md`](docs/agents/secrets.md) | touches config, environment variables, keys, auth, payments, wallets, CORS or frontend variables |
| [`docs/agents/deployments.md`](docs/agents/deployments.md) | touches hosting, `vercel.json`, CI deploys, or merges to `main` during the hackathon |
| [`docs/agents/docs.md`](docs/agents/docs.md) | changes behavior, setup, architecture, env vars, folders or a public API (it says which doc to update), or edits the README |
| [`docs/agents/hygiene.md`](docs/agents/hygiene.md) | adds files, dependencies or folders, or before opening a pull request |
| [`docs/agents/branches.md`](docs/agents/branches.md) | starts, merges or syncs a branch |
| [`docs/agents/review.md`](docs/agents/review.md) | is a review, or needs one |
| [`docs/agents/ui.md`](docs/agents/ui.md) | builds or changes anything a user sees (pages, components, forms, copy, styles) |

## One task per session

- A session handles **exactly one task**: a roadmap row, a review or an audit. A session started by the pilot (`/pilot`) has its task confirmed; otherwise propose the next ⬜ task whose dependencies are ✅ and wait for confirmation.
- Read this file, the project note, the roadmap, and only what the task needs.
- Work outside the task (another feature, a bug elsewhere) goes to a new session: say so and hand it off. Review fixes for this task are part of it.
- **End** once the pull request is open and its checks have run; do not start the next task. Report: PR number, CI result, what was done, how it was tested, anything uncertain. Without the pilot, suggest `/pilot` for the next task.
- Nothing lives only in the conversation: what the next session needs goes in the PR body, the roadmap row or the decision log.
- Parallel sessions on one machine each use their own git worktree.

## Repository layout

| Folder | Role | Language |
|---|---|---|
| `soroban/` | smart account contract | Rust |
| `sdk/` | `vercelSigner` package (`emptyenv`) | TypeScript |
| `cli/` | account creation and owner command | TypeScript |
| `demo/` | demo site | TypeScript, Next.js |
| `scripts/` | one-command demo, one-command deployment and problem count | TypeScript |
| `spike/` | Vercel function that measures OIDC tokens, deployed by `npm run deploy` | JavaScript |
| `contracts/` | built contract, and example data tested by both sides | Wasm, JSON |

One component per folder, created by its own task; the folder name is the commit scope.

## Stack and commands

- Stack: Rust (soroban-sdk 28, the version stellar CLI 28 builds), TypeScript SDK and CLI, Next.js demo site for Vercel (not deployed yet), Stellar testnet
- `spike/`: `cd spike && npm test` (Node 24, no dependencies); deployment in `docs/token-spike.md`
- `soroban/` (Rust 1.97.1, stellar CLI 28.1.0): `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked`, `stellar contract build --locked`
- `sdk/`, `cli/`, `scripts/` and `demo/` are npm workspaces, on Node 24. At the root:
  - install and build: `npm ci`; rebuild `sdk/` and `cli/`: `npm run build`
  - check types and test: `npm run check`, `npm test` (one package: add `-w sdk`, `-w cli`, `-w scripts` or `-w demo`)
  - run the account command: `npm run emptyenv -- --help`
  - full run on testnet, never in CI: `npm run testnet`
  - one-command demo on testnet: `npm run demo`
- `demo/`: run locally with `npm run site` (testnet and test tokens, http://localhost:3219); build with `npm run build -w demo`; its tests also run `next build`, and skip the browser visit when no Chrome is found (`CHROME_PATH`)
- Deployment, run by the user only: `npm run deploy` ([`docs/deploy.md`](docs/deploy.md)); only `main` deploys (`demo/vercel.json`)
- Problem count, 30 to 60 minutes of GitHub requests: `GITHUB_TOKEN="$(gh auth token)" node scripts/count/main.ts` ([`docs/problem.md`](docs/problem.md))

## Rules

### Language

Everything in the repository is in **English**: code, identifiers, comments, commits, docs, README, issues, pull requests. Talking to the user (chat, questions, reports) is always in **French**.

### Commits

[Conventional Commits](https://www.conventionalcommits.org/), enforced by `.githooks/commit-msg`: `<type>(<scope>): <subject>`, types `feat fix docs style refactor perf test build ci chore revert`, imperative lowercase subject, no trailing period, 72 characters max. One logical change per commit; every commit builds. Never `--no-verify`: if a hook blocks by mistake, tell the user.

### Branches and pull requests

**Never commit or push to `main`** (the hooks block it). Full rules: [`docs/agents/branches.md`](docs/agents/branches.md).

- A feature lives on `feature/<name>`; each task branches from it (`feat/<name>-<task>`) and returns by a squash-merged pull request. The roadmap names both.
- A finished feature goes to `main` in one pull request, after a full review by a separate agent.
- Merging is autonomous when CI is green and no required review has a blocking finding left. Never during the merge freeze.

**CI.** Every pull request must pass the `ci` check before merging. Never disable a job, skip a test or loosen a lint rule to make it pass; fix the cause or tell the user.

### Process level

This project runs at the **light** level.

**`light`**: one branch per task, merged into its feature branch. A separate review is required only for PRs touching secrets, auth, payments, transactions or smart contracts, or changing more than about 300 lines. Review comments do not block the merge; blocking findings must be fixed. `/scout-audit` reviews the whole project before submission.

### Crunch mode

Crunch mode starts at **2026-12-29 09:00 Europe/Paris**, the merge freeze at **2026-12-29 20:30 Europe/Paris**, the deadline is **2026-12-29 21:00 Europe/Paris (UTC+1)**. Check `date` at the start of every session.
- **Crunch:** no new features, no refactoring; only demo-path fixes, deliverables and docs, on small `hotfix/<topic>` PRs. Review limited to demo-breaking bugs and secrets (the user's approval replaces it if time is short). Non-blocking comments get "Deferred until after the hackathon" and are resolved.
- **Freeze:** nothing is merged unless the user asks for that specific change.

### Always

- No secret in code, tests, docs, comments, commits or logs: environment variables only, listed in `.env.example`. If one is committed or exposed, stop and tell the user at once.
- Comments explain why, not what; no commented-out code, no vague `TODO`; public functions have a docstring.
- Docs are updated in the same pull request as the change (`docs/agents/docs.md` says which).
- No scratch files, dead code or template leftovers.
