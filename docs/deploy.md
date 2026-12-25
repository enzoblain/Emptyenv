# Deploy the site

One command measures Vercel's tokens, creates the account on testnet, deploys the [demo site](demo-site.md) and checks it. **It has never run against the real Vercel**: it was tested with a fake one.

## Your steps

You need Node 24 or later, a free Vercel account, and a browser with passkeys.

1. Sign in to Vercel:

   ```bash
   npx vercel login
   ```

2. At the root of the repository:

   ```bash
   npm run deploy
   ```

   If you are not signed in, it stops and repeats step 1. It never starts a sign-in by itself: that step is yours.

3. Check the team it shows and type `yes`.
4. When the browser opens, create the passkey, then approve once with it. This passkey owns the account.
5. At the end, put the changed files in a pull request with the commands it prints.

If it stops, read the message and run `npm run deploy` again: it continues, and never creates or pays twice. After a `STOP`, it stops again: the result is kept. To see the plan first: `npm run deploy -- --dry-run`.

## What can stop it

| Message | Meaning |
|---|---|
| `STOP. Vercel exchanged a token...` or `STOP. Repeated runs could not show...` | The [switch rule](token-spike.md#choice-and-switch-rule) applies: Vercel KMS replaces OIDC. The first one is final. |
| `STOP. ... the contract would refuse it` | The token is safe, but the contract needs a change. The exact differences are listed. |
| `You are not signed in to Vercel` | Do step 1, then run the command again. |
| `already has a project named ...` | That project was not made by this command, so it is left alone. Rename or delete it. |
| `Nobody sells ... test USDC` | Try later, or add `-- --test-xlm`. |
| `A temporary access to the previews ... may remain` | Run the command again to remove it, or remove it where the message says. |
| `The project ... was deleted or renamed` | The account only trusts that project. Follow the message. |
| `do this step by hand` | The preview could not be reached. Follow the message: one click, then one command. |

## Good to know

- **Two Vercel projects:** `emptyenv-token-spike` and `emptyenv-demo`. The command prints how to delete the first one. You can do it as soon as a result is recorded.
- **Progress and keys** are in `.emptyenv/deploy/`, which git ignores. They are worth nothing outside testnet, but without them the command cannot continue.
- **Upload:** only files that git follows, from a temporary copy. Changes not committed yet are included.
- **The preview stays protected.** Vercel asks visitors to sign in. The command opens it for itself with a [temporary secret](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation), then revokes it. Every run starts and ends by checking that none is left, also after Ctrl+C.
- **Measure the tokens again** with `npm run deploy -- --measure-again`, for example after the contract changed. Earlier results stay in `docs/`, and one `yes` stops the deployment for good.
- **Publish a later change** by running the command again: it deploys only if the files changed.
- **The CLI version is pinned** in [`scripts/deploy/vercel.ts`](../scripts/deploy/vercel.ts).

## Not verified on Vercel

Read in the documentation, the API description or the source of the CLI, but never seen working:

- the settings of the projects, sent through `vercel api`, and the form of its answers;
- that the project's own domains are public by default, and that a new temporary secret opens a preview made earlier;
- that the build works on Vercel's machines. `vercel build` succeeded on a computer;
- everything that [the token spike](token-spike.md) measures.
