---
title: "Focuses"
description: "Choose what slopsec looks for: one goal, several at once, or all of them."
---

A focus is a goal, such as CI speed or unneeded code. It supplies the instructions for the review, revalidate, and triage prompts, and decides which files are read. slopsec has no default goal, so every review names at least one.

```bash
npx slopsec focuses                              # list them
npx slopsec scan --focus ci-speed                # queue its files
npx slopsec process --focus ci-speed             # review them
```

[`init`](getting-started.md) asks for the goals and runs these steps for you.

Every focus tells the agent to read code only. The agent puts each fix in the finding's `recommendation`, and is told not to edit files or open pull requests.

## Built-in focuses

| Name | Looks for | Files queued |
|---|---|---|
| `compute-wins` | CPU, RAM, and compute waste | Source, tooling, CI, and agent files |
| `tool-call-wins` | Commands and tools that keep agents waiting | Tooling, agent files, and MCP code |
| `agent-evals` | Agent instructions and tools likely to fail, with an eval case for each | Agent files, prompts, evals, and MCP code |
| `slop` | Unneeded code | Source and tests |
| `cost-and-perf` | Things that cost money or make users wait | Source, SQL, and infrastructure |
| `backlog` | Issues and pull requests that can be closed | A [local export](#export-the-backlog) |
| `useless-tests` | Tests to trim, fix, or delete | Tests |
| `ci-speed` | Faster and cheaper CI | CI and tooling |
| `monorepo` | Duplicate contracts and classes across packages, and ignored package boundaries | Source, schemas, and package manifests |

A broad focus on a large repository can queue thousands of files. Use `process --limit <n>` or `--filter <prefix>` to try a sample before you pay for a full run.

## Run several at once

Separate names with commas, or use `all`:

```bash
npx slopsec scan --focus slop,ci-speed,useless-tests
npx slopsec process --focus slop,ci-speed,useless-tests --concurrency 6

npx slopsec scan --focus all
npx slopsec process --focus all
```

`init`, `setup`, `process`, `revalidate`, and `triage` run the goals at the same time. The goals share the `--concurrency` limit, so six batches run at once in this example, not six for each goal. A goal with work left uses the slots that a finished goal frees. Each output line starts with the goal's name.

If one goal fails, the others continue and the command exits with code 1. If the provider runs out of quota, all goals stop. `--limit` counts files for each goal.

A file that several goals cover is reviewed once for each goal, and each review is paid for. After `scan`, `--focus all` means every goal that has queued files, so an empty goal such as `backlog` without an export doesn't cause an error.

## Results

Each focus stores its records in `data/<project-id>--<focus>/`, so results don't mix. That directory name also works as a `--project-id`. Use it to pick one goal with `export` and `metrics`, which have no `--focus` option. With the base project id they include all of that project's goals, and without a `--project-id` they include every project.

Severity is `HIGH`, `MEDIUM`, or `LOW`, and each focus defines what they mean. Descriptions open with the size of the win, the risk of the change, and whether the figures are measured or estimated. `triage` adds a priority, a `win`, and a `changeRisk`.

## Supply measurements

The agent reads files and doesn't run your project. It can't see agent transcripts, CI history, or bills unless you summarize them. Without measurements, it labels figures as estimated.

Add numbers to `data/<project-id>--<focus>/INFO.md` before `process`, such as slow tool calls for `tool-call-wins`, job durations and run counts for `ci-speed`, or flake counts for `useless-tests`. `init` writes a project summary there and keeps the file if it already exists. If you run `scan` first instead, it copies `data/<project-id>/INFO.md` once.

`INFO.md` is sent to your model provider with every prompt. Remove secrets and personal data first.

## Export the backlog

The `backlog` focus reads one JSON file per item from `.backlog/` in the
target repository. Run this there with the GitHub CLI and `jq`, and add
`.backlog/` to `.gitignore`:

```bash
fields=number,title,body,author,labels,createdAt,updatedAt,comments
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
for kind in issue pr; do
  dir=.backlog/$([ "$kind" = pr ] && echo pulls || echo issues)
  mkdir -p "$dir"
  gh "$kind" list --state open --limit 1000 --json "$fields" |
    jq -c --arg now "$now" '.[] + {exportedAt: $now}' |
    while IFS= read -r item; do
      printf '%s\n' "$item" > "$dir/$(printf '%s' "$item" | jq .number).json"
    done
done
```

Findings include a draft closing comment. Closing the items is up to you.

## Define your own

Add entries to `focuses` in `slopsec.config.ts`. An entry with a built-in's name replaces it. `all` is reserved. `defaultFocus` applies when a command runs without `--focus`, and takes the same values: a name, several separated by commas, or `all`.

```ts
import { defineConfig } from "slopsec/config";

export default defineConfig({
  projects: [{ id: "my-app", root: "../my-app" }],
  defaultFocus: "accessibility,slop",
  focuses: {
    accessibility: {
      summary: "Barriers for keyboard and screen reader users",
      label: "A11Y",
      role: "You are an accessibility engineer reviewing a web application.",
      lookFor: "- Controls without accessible names\n- Actions that need a mouse",
      categories: {
        "missing-name": "A control without an accessible name",
        "mouse-only": "An action the keyboard cannot reach",
      },
      evidence: "Name the component and the user task that it blocks.",
      ignore: "- Components that are never rendered",
      severities: {
        HIGH: "Blocks a user from completing a task",
        MEDIUM: "Makes a task harder",
      },
      recommendation: "The markup or handler to change.",
      disprove: "Check whether a parent or shared component already handles it.",
      files: { include: ["src/**/*.tsx"], exclude: ["**/*.test.tsx"] },
    },
  },
});
```

The read-only rules and the JSON output format are added to every focus, and you can't change them from the config.
