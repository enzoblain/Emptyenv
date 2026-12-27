# Documentation

Read when your task changes behavior, setup, architecture, environment variables, folders or a public API, or edits the README. Docs are updated **in the same pull request as the change**; a PR that changes behavior without its docs is incomplete and the reviewer flags it.

| If your change... | Update |
|---|---|
| adds or changes a user-facing feature | README: *How it works* and *In your payment code*, *Recorded run* (`docs/images/`) if the UI changed |
| changes the architecture, a component or a data flow | README: *How it works* diagram, and `docs/architecture.md` |
| adds, removes or changes how a sponsor technology is used | README: *Built with* section, with links to the files |
| changes setup, commands, dependencies or prerequisites | README: *Getting started*, and the commands in `CLAUDE.md` |
| adds or renames an environment variable | `.env.example` |
| adds, moves or removes a top-level folder, or changes the hosting | README: *Project structure*, and `CLAUDE.md` |
| changes a public function, API route or contract interface | its docstring, and `docs/api.md` (the contract interface) |
| changes a fact about a similar project | `docs/comparison.md`, with its source, then README: *Similar projects* |
| finishes or drops a planned item | README: *Unfinished, and next*, and `docs/roadmap.md` |

- English, professional tone, no secrets, nothing the code does not actually do; never describe a feature before it works. What was only tested with test data, a fake service or an automatic approval is described that way.
- Docs go in the same commit or in a `docs(<scope>): ...` commit on the same branch; architecture notes that do not fit the README go in `docs/`, diagrams in Mermaid.

## README structure

The first screen must be enough for someone who reads for 30 seconds:

1. Title and one-sentence pitch, with the daily cap, the allow list and the fee key that stays on the server.
2. **How it works**: one sentence and the Mermaid diagram; the live link once it exists; the one-command demo; three proofs; the state in one line, with what has not run.

Then:

3. **The open question**: what is still to be measured on Vercel.
4. **Recorded run**: the recording of the demo site.
5. **The demo**: the one-command demo and the local site.
6. **Why Stellar**: what the network gives that the project needs, in three lines.
7. **Claims and proof**: each claim with its test, file or transaction.
8. **The problem**: who has it, with sourced facts, and how weak the evidence is.
9. **In your payment code**: what the user prepares, then changes.
10. **Limits**: what the project does not protect against or has not measured.
11. **Similar projects**: a short table; the sources are in `docs/comparison.md`.
12. **Unfinished, and next**: what would come after.
13. **Built with Stellar**: where and how each sponsor technology is used, with links to the files.
14. **Getting started**: setup that works in under 2 minutes on a clean machine.
15. **Project structure**: short tree of the main folders.
16. **Team and license**.

A figure, a quote or a statement about someone else's work links to its source, read by the person who writes it. A measurement made by a third party is called that, with its date.

Concise and factual: no marketing superlatives, no emoji in headings, no claim the code does not support.
