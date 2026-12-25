# Emptyenv

> Pay from your Vercel app on Stellar with no key to the money on the server.

Built for **Stellar Hacks: Full Orbit**.

## Demo

- Live app: _coming soon_
- Demo video: _coming soon_

## The problem

Apps that pay from a server keep the account's secret key in an environment variable. Whoever reads it once can empty the account from anywhere.

## The solution

The money sits in a smart account. For each payment the server asks Vercel for a signed identity token bound to that exact call, and the contract checks the signature, project, environment, daily cap and recipient.

The server still holds a small fee key that pays network fees. It has no right over the money.

## How it works

_Architecture overview and diagram to be added as the project is built._

## Built with Stellar

_Where and how each sponsor technology is used, with links to the relevant files._

## Getting started

### Prerequisites

### Installation

```bash
TBD
```

### Run

```bash
TBD
```

## Project structure

```
docs/    roadmap, agent guides, token spike findings
demo/    demo site (not built yet)
spike/   throwaway Vercel function that measures OIDC tokens
```

## Roadmap

## Team

[enzoblain](https://github.com/enzoblain)

## License

[Apache License 2.0](LICENSE)
