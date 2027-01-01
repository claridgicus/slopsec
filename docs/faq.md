---
title: "FAQ"
description: "Installation, cost, privacy, CI, and resuming."
---

## Can I install it with npm?

Yes, with `npm install -g slopsec`. `init` then installs the same version in the workspace. To upgrade a workspace, run `npm install slopsec@latest` inside `.slopsec/`. While slopsec is at 0.x, a minor version can contain breaking changes.

## Which package manager do I need?

Any of npm, pnpm, or Bun can install a `.slopsec/` workspace. `init` uses pnpm or npm, whichever it finds. Run commands in the workspace with `npx slopsec`, which works after any of them. Working on slopsec itself needs pnpm.

## Does my repository have to use JavaScript?

No. The agents read any text file. The built-in focuses choose files by extension and path; run `npx slopsec scan` to see how many files a focus covers. If one misses your files, [define a focus](focuses.md#define-your-own) with your own globs.

## Should I commit `.slopsec/`?

Yes, so your team shares the config and project context. The scaffold's `.gitignore` excludes credentials, results, and run state.

## How much does it cost?

`process` and `revalidate` are the expensive stages. Cost depends on the model, the thinking level, the number of files, and the number of goals. `init` shows an estimate before it starts. The estimate uses what your earlier reviews cost, or averages measured with Claude Opus 5.6 at medium thinking. Other models have no estimate until you've reviewed 20 files with them for a goal, so run `process --limit 20` first. `init --max-cost-usd` caps a run.

`triage` is cheaper, because it reads only the findings and uses a smaller model.

## How many findings are wrong?

It varies by codebase, goal, and model. Run `revalidate` before you act on findings. It reads the code again and marks the ones that don't hold up. Measurements in `INFO.md` also help.

## Can I run all the goals at once?

Yes, with `--focus all`. See [run several at once](focuses.md#run-several-at-once).

## Does slopsec change my code?

No. It tells its agents to suggest fixes only. When a review ends, it can print a prompt for your own coding agent to apply them.

## Where does my code go?

The agents send source code to the model provider you choose, and that provider's data policy applies. slopsec doesn't report telemetry.

## Can I run it in CI?

Yes. See [reviewing changes](reviewing-changes.md) for pull requests. For a scheduled review of the whole repository:

```bash
npx slopsec scan --focus all
npx slopsec process --focus all
npx slopsec revalidate --focus all --min-severity HIGH
npx slopsec export --format json --out findings.json
```

Keep `data/` between runs, or every run starts from the beginning.

## What happens when I run a command again?

- `scan` adds new files and leaves reviewed files alone.
- `process` reviews files that are waiting or failed. `--reinvestigate` reviews finished files again. `--reinvestigate <N>` skips files already reviewed in wave `N`.
- `revalidate` checks findings without a verdict. `--force` checks all of them.

This also applies after Ctrl-C, a network error, or running out of quota.

## Why does `npx` fail with `EBADDEVENGINES`?

The nearest `package.json` requires a package manager other than npm in `devEngines.packageManager`. `.slopsec/` has its own `package.json` without that setting, so run the command from inside `.slopsec/`.

## Can I use my deepsec results?

No. slopsec reads neither `.deepsec/` workspaces nor their records, and it leaves them alone.
