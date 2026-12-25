# Documentation

Read when your task changes behavior, setup, architecture, environment variables, folders or a public API, or edits the README. Docs are updated **in the same pull request as the change**; a PR that changes behavior without its docs is incomplete and the reviewer flags it.

| If your change... | Update |
|---|---|
| adds or changes a user-facing feature | README: *How it works* and *The one-line change*, *Recorded run* (`docs/images/`) if the UI changed |
| changes the architecture, a component or a data flow | README: *How it works* diagram, and `docs/architecture.md` |
| adds, removes or changes how a sponsor technology is used | README: *Built with* section, with links to the files |
| changes setup, commands, dependencies or prerequisites | README: *Getting started*, and the commands in `CLAUDE.md` |
| adds or renames an environment variable | `.env.example` |
| adds, moves or removes a top-level folder, or changes the hosting | README: *Project structure*, and `CLAUDE.md` |
| changes a public function, API route or contract interface | its docstring, and `docs/api.md` (the contract interface) |
| finishes or drops a planned item | README: *Unfinished, and next*, and `docs/roadmap.md` |

- English, professional tone, no secrets, nothing the code does not actually do; never describe a feature before it works. What was only tested with test data, a fake service or an automatic approval is described that way.
- Docs go in the same commit or in a `docs(<scope>): ...` commit on the same branch; architecture notes that do not fit the README go in `docs/`, diagrams in Mermaid.

## README structure

1. Title and one-line pitch, badges if relevant.
2. **Recorded run**: the recording of the demo site; the live app and demo video once they exist.
3. **How to run**: the one-command demo and the local site.
4. **Claims and proof**: each claim with its test, file or transaction.
5. **The problem**: who has it and why it matters.
6. **How it works**: architecture, with a Mermaid diagram.
7. **The one-line change**: what the user changes in their code.
8. **Limits**: what the project does not protect against or has not measured.
9. **Similar projects**.
10. **Unfinished, and next**: what would come after.
11. **Built with Stellar**: where and how each sponsor technology is used, with links to the files. Judges look for this.
12. **Getting started**: setup that works in under 2 minutes on a clean machine.
13. **Project structure**: short tree of the main folders.
14. **Team**: names, roles, links.
15. **License**.

Concise and factual: no marketing superlatives, no emoji in headings, no claim the code does not support.
