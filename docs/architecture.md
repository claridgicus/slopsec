---
title: "Architecture"
description: "How slopsec turns goals into queued files, reviews, and findings."
---

## Pipeline

```
 setup:   scaffold → install → login ─┬→ goal A: summary → queue → review
                                      └→ goal B: summary → queue → review

 later:   scan → process → revalidate → triage / enrich → report / export
```

`slopsec init` and `slopsec setup` run the first line. Install and login happen
once. After that, each goal goes through its own phases at the same time as the
others. Each phase writes a checkpoint, and a retry skips the phases that are
complete.

## One namespace per goal

Every goal, or [focus](focuses.md), stores its records in
`data/<projectId>--<focus>/`. Goals never write to the same file record, so
they can run side by side. [Data layout](data-layout.md) documents every file.

## One pool per run

A `RunPool` (`packages/processor/src/run-pool.ts`) holds what the goals in a run
share: the concurrency limit, the cost limit, and the stop signal. Each batch
waits for a slot in the pool. Because the provider's quota is shared, one
exhausted quota stops every goal. An ordinary failure stops only the goal it
happened in.

## Stage details

### scan

- **What it does:** Lists the files that match the focus's globs, minus ignored
  paths, and writes a FileRecord for each with `status: "pending"`.
- **Cost:** Free. It doesn't use a model.

### process

- **What it does:** Sends batches of pending files to an agent with the focus's
  prompt and `INFO.md`, parses the JSON response into findings, and writes them
  to each FileRecord.
- **Cost:** This is the expensive stage.
- **Inputs:** Pending FileRecords, `INFO.md`, and the focus definition
  (`packages/processor/src/prompt/`).
- **Outputs:** `findings[]`, a new `analysisHistory[]` entry, and
  `status: "analyzed"`.

Three agent backends are supported:

| `--agent` | SDK | Default model |
|---|---|---|
| `codex` (default) | `@openai/codex-sdk` | `gpt-6.3-astra` |
| `claude` | `@anthropic-ai/claude-agent-sdk` | `claude-opus-5-6` |
| `pi` | `@earendil-works/pi-coding-agent` | `zai/glm-5.2` |

Same prompt, same JSON output schema. You can mix backends within a
project — re-process a file with a different agent and the second run's
findings get merged with the first.

`--concurrency 5 --batch-size 5` runs 5 batches of 5 files at a time. The processor claims
files atomically via `lockedByRunId` so multiple workers can run in
parallel without stepping on each other.

### revalidate

- **What it does:** Re-check existing findings for false positives. The
  agent re-reads the code, consults git history (was this fixed?), and
  emits a verdict: `true-positive`, `false-positive`, `fixed`, or
  `uncertain`.
- **Cost:** $$. Comparable to `process`. Use `--min-severity HIGH` to check only the most important findings.
- **Inputs:** Findings with no `revalidation` field, or with `--force`.
- **Outputs:** `revalidation: { verdict, reasoning, … }` on each finding.

### triage

- **What it does:** Sorts findings into P0, P1, P2, or skip from their text,
  using the size of the win and the risk of the change.
- **Cost:** Low. It uses a smaller model and doesn't read code.
- **Failures:** Findings without a valid answer stay untriaged, and the
  command exits with code 1. Run it again to retry them.

### enrich

- **What it does:** Attach git committer info and (with a plugin)
  ownership data to FileRecords with findings.
- **Cost:** Free if no ownership plugin; otherwise one HTTP round-trip
  per file to the ownership provider.
- **Inputs:** FileRecords with findings, the project's git history.
- **Outputs:** `gitInfo: { recentCommitters, ownership }` on each record.

### export / report / metrics

Read-only stages. Don't modify FileRecords; just shape the data for human
or downstream consumption.

- **export** — flat list of findings as JSON or directory of markdown.
- **report** — Markdown summary and JSON for each focus.
- **metrics** — cross-project counts and TP rates.

## Plugin architecture

Extension points, all defined in
[`packages/core/src/plugin.ts`](https://github.com/claridgicus/slopsec/blob/main/packages/core/src/plugin.ts):

- `notifiers` — additive
- `agents` — additive
- `ownership` — single-slot (last plugin wins)
- `people` — single-slot
- `executor` — single-slot

A plugin registers via `slopsec.config.ts`:

```ts
export default defineConfig({
  plugins: [myPlugin()],
});
```

The CLI calls `loadConfig()` before parsing args, builds a `PluginRegistry`
from the active plugins, and stashes it on a module-level singleton
(`getRegistry()`). All internal code consults the registry rather than
hard-coding integrations.

See [plugins](plugins.md) for the full plugin authoring guide.

## Design decisions

1. **One file = one FileRecord.** The unit of work is a source file, not
   a finding. Scanner, processor, and revalidator all operate on files,
   so atomic per-file locking and idempotent merges fall out naturally.

2. **Append-only analysis history.** Re-running the processor doesn't
   overwrite past findings. It appends a new entry to `analysisHistory`
   and merges new findings (deduped by category and title) into `findings`. You
   can re-run with a different agent, prompt, or model and keep
   the earlier results.

3. **Goals are data.** A focus is a plain object with prompt text, categories,
   severities, and globs. The output format and the read-only rules stay in
   code, so a custom focus can't break parsing.
