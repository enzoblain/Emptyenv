# Deploy the site

One command measures Vercel's tokens, creates the account on testnet, deploys the [demo site](demo-site.md) and checks it. It made https://emptyenv-demo.vercel.app on 2026-12-27: [evidence](testnet.md#live-site).

## Your steps

You need Node 24 or later, a free Vercel account (the Hobby plan is enough), and a browser with passkeys.

1. Sign in to Vercel, with the same version of the CLI as the deployment, so that it is downloaded once:

   ```bash
   npx vercel@69.10.0 login
   ```

   npm asks to install the package: type `y`. It downloads a large program (174 MB once unpacked) and shows little while it does. Then the browser opens by itself: check that the code is the one in the terminal, and approve.

2. At the root of the repository:

   ```bash
   npm run deploy
   ```

   If you are not signed in, it stops and repeats step 1. It never starts a sign-in by itself: that step is yours.

3. Check the team it shows and type `yes`.
4. When the browser opens, create the passkey, then approve once with it. This passkey owns the account.
5. At the end, put the changed files in a pull request with the commands it prints.

If it stops, read the message and run `npm run deploy` again: it continues, and never creates or pays twice. One exception: if it stopped before the preview was refused, and its test payment is more than 20 hours old, it makes a new one. After a `STOP`, it stops again: the result is kept. To see the plan first: `npm run deploy -- --dry-run`.

## What can stop it

| Message | Meaning |
|---|---|
| `STOP. Vercel exchanged a token...` or `STOP. Repeated runs could not show...` | The [switch rule](token-spike.md#choice-and-switch-rule) applies: Vercel KMS replaces OIDC. The first one is final. |
| `STOP. ... the contract would refuse it` | The token is safe, but the contract needs a change. The exact differences are listed. |
| `You are not signed in to Vercel` | Do step 1, then run the command again. |
| `Vercel did not say who is signed in` | Usually the connection: the line below gives the reason. You do not need to sign in again. |
| `This command failed` | The lines below give Vercel's reason and, for a build, the address of its log. |
| `... is not public: Vercel asks for a sign-in` | The team protects production too. Change the setting that the message names, then run the command again. |
| `already has a project named ...` | That project was not made by this command, so it is left alone. Rename or delete it. |
| `Nobody sells ... test USDC` | Try later, or add `-- --test-xlm`. |
| `The payment has no known result`, or a purchase that `stays unknown` | Follow the message: look on the explorer, then change the one field it names in `.emptyenv/deploy/progress.json`. Never delete that folder. |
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
- **The public address** is `emptyenv-demo.vercel.app` if it is free. Otherwise Vercel chooses another one, and the command uses and prints that one.
- **The CLI version is pinned** in [`scripts/deploy/vercel.ts`](../scripts/deploy/vercel.ts).

## What the first real run showed

Before it, every command, option and answer was compared with the source of CLI 69.10.0, and every request with Vercel's [API description](https://openapi.vercel.sh). The run of 2026-12-27, on one team, ended with a token result, a public site that anyone can open and that pays, and a payment from a real preview refused. So the project settings, the build on Vercel's machines and the public address worked.

**Still not seen on the real Vercel:** most of the messages above, a run that stops halfway and continues, and a second run on an existing site. The evidence does not say whether the temporary secret or a person opened the preview.
