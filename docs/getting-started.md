---
title: "Getting started"
description: "Set up slopsec and run your first review."
---

## Install

slopsec isn't published to npm yet. Build it from a clone, with Node.js 22 or later:

```bash
git clone https://github.com/claridgicus/slopsec.git
cd slopsec
npx pnpm@8.15.9 install
npx pnpm@8.15.9 bundle
```

The commands on this page that start with `slopsec init` run that build. A shell alias keeps them short:

```bash
alias slopsec="node /path/to/slopsec/packages/slopsec/dist/cli.mjs"
```

## Run your first review

From the root of the repository you want to review:

```bash
slopsec init
```

It asks you three things:

1. **What to look for.** Type one number, several such as `1,3`, or `all`. Goals you pick together run at the same time. If they cover more than 100 files, slopsec also asks how many to review now. See [focuses](focuses.md).
2. **How to reach a model.** The default is [CLIProxyAPI](models.md#cliproxyapi) on your machine, which must be running. You can also use your [own API key](#using-your-own-api-key), a [local subscription](#using-local-subscriptions), or Vercel AI Gateway. The gateway and API key routes also link a Vercel project.
3. **Which model to use**, and how hard it should think.

After that, slopsec works on its own. It creates a `.slopsec/` folder, installs itself there, writes a short project summary for each goal, queues the files that each goal covers, and reviews them.

## Continue a review

If a run stops, run the same command again. Finished files aren't reviewed again. The same command also continues with the rest of the files after a run with `--limit`, or starts another goal.

To limit a run:

```bash
slopsec init --focus slop,ci-speed --limit 20
slopsec init --focus all --max-cost-usd 100 --max-duration 2h
```

`--limit` counts files for each goal. `--max-cost-usd` covers all goals together. Durations need a unit: `ms`, `s`, `m`, or `h`. Batches that are already running when slopsec reaches the cost limit still finish, so the final cost can be a little higher.

## When the run finishes

In an interactive terminal, slopsec shows the number of findings and offers three choices:

- **Revalidate the findings (recommended)** reads the code behind each finding again and records a verdict. Findings come from one pass, so expect some that don't hold up. This costs about as much as the review.
- **Fix them with your coding agent** prints a prompt that tells an agent to export the findings, check each one, and fix the real ones.
- **Exit** prints both steps as commands.

slopsec prints a summary instead when you pass `--yes`, `--headless`, or `--no-tui`, or when no terminal is attached.

## Everyday commands

Run these from inside `.slopsec/`. They use the copy of slopsec that `init` installed there, whichever package manager you use:

```bash
npx slopsec focuses                          # list the goals
npx slopsec scan --focus slop,ci-speed       # queue files, without a model
npx slopsec process --focus slop,ci-speed    # review queued files
npx slopsec revalidate --focus slop,ci-speed # check the findings
npx slopsec report --focus slop,ci-speed     # one report for each goal
npx slopsec export --format md-dir --out ./findings
```

`init` saves your goals as `defaultFocus`, so you can leave out `--focus` to use them again.

## Using your own API key

This route also links a Vercel project, which `sandbox` commands need. To use your own OpenAI key:

```bash
MY_OPENAI_KEY=... slopsec init \
  --agent codex \
  --model-auth direct \
  --ai-provider openai \
  --ai-api-key-env MY_OPENAI_KEY
```

For Anthropic, use `--agent claude --ai-provider anthropic`. slopsec stores the name of the environment variable, not the key. Set the variable again for later commands, or put it in `.slopsec/.env.local`. See [vercel-setup](vercel-setup.md) for other providers.

## Using local subscriptions

If the `claude` or `codex` CLI is logged in on your machine, slopsec can use that login:

```bash
slopsec init --model-auth local
```

The login must belong to the agent you run: `claude` for `--agent claude`, or `codex` for `--agent codex`. `sandbox` commands can't use a local login.

## Create the files only

```bash
slopsec init --scaffold-only
```

This writes the `.slopsec/` folder and stops. It doesn't install anything or call a model. To continue by hand, run `npm install` inside `.slopsec/`, then `npx slopsec setup --focus <names>`.

## Add measurements

`init` writes a project summary to `data/<project-id>--<goal>/INFO.md`. It's part of every prompt, and slopsec keeps your edits. The agent can't see CI history, bills, or agent transcripts, so add numbers there if you have them. See [supply measurements](focuses.md#supply-measurements).

## Run from CI or an agent

Without a terminal, slopsec never prompts or opens a browser. You must name the goals:

```bash
# Show what setup would do, without changing anything
slopsec init --focus ci-speed --plan --output json

# Accept the defaults and stream events
slopsec init --focus ci-speed --yes --output jsonl
```

`--yes` uses the newest model. Pass `--model-profile best`, `value`, or `budget` to choose by benchmark instead; see [models](models.md#recommended-models-on-other-routes).

Exit code 2 means that slopsec needs input, and the JSON output says what. Exit code 3 means that it reached a cost or time limit, and the same command continues the run.

Agents should read `.slopsec/node_modules/slopsec/SKILL.md` first. It lists the docs that match the installed version.

## Review more than one repository

One workspace can hold several repositories:

```bash
npx slopsec init-project ../another-service --id another-service
npx slopsec setup --project-id another-service --focus slop
```

With more than one project, pass `--project-id` to the everyday commands.

## Trust

Treat slopsec like a coding agent that can read your files, and only run it on code you trust. See [reviewing changes](reviewing-changes.md) for pull requests, or use [`sandbox`](vercel-setup.md#running-distributed-work).
