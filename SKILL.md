---
name: slopsec
description: Run slopsec, which reviews a codebase for chosen goals such as unneeded code, CI speed, compute cost, or useless tests, and suggests fixes. Activates when the user invokes /slopsec or asks to run slopsec on a repository, branch, or uncommitted changes.
---

# Review this repository with slopsec

slopsec sends source files to AI agents that pursue one or more goals and record findings with suggested fixes. It keeps everything in a `.slopsec/` folder. A review costs money in proportion to the files it reads.

## 1. Ask for the goals and the scope

Ask both questions before you run anything. Use a structured question tool if you have one.

- **Goals:** one or more of `compute-wins`, `tool-call-wins`, `agent-evals`, `slop`, `cost-and-perf`, `backlog`, `useless-tests`, `ci-speed`, and `monorepo`, or `all`.
- **Scope:** uncommitted changes, the diff to the main branch, or the entire codebase. Warn the user that the entire codebase is the expensive choice. To get a figure, add `--plan --output json` to the `init` command in step 2 and read `estimate`. It's in US dollars at API prices, and a subscription isn't billed for it. Offer `--limit <n>`, which caps the files reviewed for each goal.

## 2. Set up the workspace

If `.slopsec/slopsec.config.ts` and `.slopsec/node_modules/slopsec` both exist, go to step 3.

Run this from the repository root:

```bash
npx -y slopsec@latest init --focus <goals> --yes --through login --output jsonl
```

This installs slopsec in `.slopsec/` and checks the model connection without reviewing anything. Run the same command again to resume or repair a setup.

Parse each output line as JSON. On a `needs_input` event, show its message and actions to the user. Exit code 2 means that input is needed. Exit code 3 means that a cost or time limit stopped the run, and the same command resumes it. Never print credentials or start an interactive login yourself.

## 3. Run the review

Run these from inside `.slopsec/`:

| Scope | Command |
|---|---|
| Uncommitted changes | `npx slopsec process --focus <goals> --diff-working` |
| Diff to main | `npx slopsec process --focus <goals> --diff origin/main` |
| Entire codebase | `npx slopsec scan --focus <goals> && npx slopsec process --focus <goals>` |

With a `--diff` option, exit code 1 means either new findings or a failed batch. Read the output to tell them apart.

## 4. Report the results

Summarize the findings. Then offer to run `npx slopsec revalidate --focus <goals>`, which removes findings that don't hold up, or `npx slopsec export --format md-dir --out ./findings`. Don't apply fixes unless the user asks.

Read the docs in `.slopsec/node_modules/slopsec/dist/docs/` before you use other options.
