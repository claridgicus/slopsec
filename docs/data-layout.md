---
title: "Data layout"
description: "The on-disk state slopsec writes for projects, files, runs, findings, and exports."
---

`data/` is slopsec's on-disk state. To move it, set
[`dataDir`](configuration.md#top-level-fields). Each project owns a directory for its
registration, and each focus you run owns another for its results.

```
data/<projectId>/
├── project.json              # rootPath, githubUrl (auto-managed)
├── INFO.md                   # context copied to a focus on its first scan
├── config.json               # priorityPaths, promptAppend, ignorePaths (optional)
└── setup/setup-state.json    # install and login checkpoints

data/<projectId>--<focus>/
├── project.json              # the same fields, plus the focus name
├── INFO.md                   # context added to this focus's prompts
├── config.json               # copied from the project on the first scan
├── setup/setup-state.json    # summary, queue, and review checkpoints
├── files/                    # one JSON per queued source file (FileRecord)
│   └── path/to/source.ts.json
├── runs/                     # one JSON per run (RunMeta)
└── reports/                  # generated Markdown and JSON reports
```

Because each focus has its own records, one file can be reviewed for one goal
and still be waiting for another, and goals can run at the same time.

Git tracks `INFO.md`, `SETUP.md`, and `config.json`, and ignores the rest.
`setup/` can contain repository paths and Vercel project IDs, but never
credential values.

The schemas below are the source of truth for any tool that reads
`data/` directly. They live in
[`packages/core/src/types.ts`](https://github.com/claridgicus/slopsec/blob/main/packages/core/src/types.ts).

## project.json — `ProjectConfig`

Auto-written on first scan; safe to edit by hand.

| Field | Type | Purpose |
|---|---|---|
| `projectId` | `string` | Matches the directory name. |
| `rootPath` | `string` | Absolute path to the codebase. Updated each scan with the most recent `--root`. |
| `createdAt` | `string` (ISO) | Project init time. |
| `githubUrl` | `string?` | `https://github.com/owner/repo/blob/branch` — used for clickable links in exports. Taken from the config, or detected from `git remote`. Never holds credentials. |
| `focus` | `string?` | The focus these results belong to. Absent for a base project. |

## config.json — per-project overrides

Optional. Read by `scan` and the AI agents. These fields win over the same
fields on the project in `slopsec.config.ts`.

| Field | Type | Purpose |
|---|---|---|
| `priorityPaths` | `string[]` | Path prefixes processed first. |
| `promptAppend` | `string` | Free-form text appended to the system prompt for this project. |
| `ignorePaths` | `string[]` | Glob patterns to skip during scan. |

## INFO.md

Markdown added to the prompts for `process`, `triage`, and `revalidate`. See
[supply measurements](focuses.md#supply-measurements).

## `setup/setup-state.json` — SetupState

Checkpoints for `slopsec init` and `slopsec setup`. The project's file covers
`install` and `login`. Each focus's file covers `info`, `queue`,
and `process`, and records the ID of its last review run.

Writes use a temporary file and a rename. A phase marked `running` or `error`
is safe to retry. A `complete` checkpoint is reused only when its inputs
haven't changed and its outputs still exist.

## `files/<path>.json` — FileRecord

The core per-file accumulator. Every stage *adds to* this record;
nothing is overwritten. Re-processing appends to `analysisHistory`. Revalidation annotates
findings rather than replacing them.

The on-disk path mirrors the source path under `<rootPath>` plus a
`.json` suffix (`src/api/auth.ts` → `files/src/api/auth.ts.json`).

### Top-level fields

| Field | Type | Purpose |
|---|---|---|
| `filePath` | `string` | Path relative to `rootPath`. |
| `projectId` | `string` | The owning project. |
| `lastScannedAt` | `string` (ISO) | Most recent scan timestamp. |
| `lastScannedRunId` | `string` | runId of the scan that last touched this file. |
| `fileHash` | `string` (sha-256) | Source content hash at last scan. |
| `findings` | `Finding[]` | Latest set of AI-produced findings. |
| `analysisHistory` | `AnalysisEntry[]` | Append-only log of every AI investigation. |
| `gitInfo` | `object?` | Git committer info + ownership data, written by `enrich`. |
| `status` | `"pending" \| "processing" \| "analyzed" \| "error"` | Lifecycle state. |
| `lockedByRunId` | `string?` | When non-empty, a run holds this file. Cleared on completion. |

### `Finding`

| Field | Type | Purpose |
|---|---|---|
| `severity` | `"HIGH" \| "MEDIUM" \| "LOW"` | Each focus defines what these mean. |
| `category` | `string` | One of the focus's categories, or `other-<topic>`. |
| `title` | `string` | One-sentence summary. |
| `description` | `string` | Full explanation. |
| `lineNumbers` | `number[]` | 1-indexed lines. |
| `recommendation` | `string` | Suggested fix. |
| `confidence` | `"high" \| "medium" \| "low"` | The agent's self-rated confidence. |
| `triage` | `Triage?` | Set by `triage`. |
| `revalidation` | `Revalidation?` | Set by `revalidate`. |

### `Triage` (set by `slopsec triage`)

| Field | Type | Purpose |
|---|---|---|
| `priority` | `"P0" \| "P1" \| "P2" \| "skip"` | Recommended action bucket. |
| `changeRisk` | `"low" \| "medium" \| "high"` | Risk of making the change. |
| `win` | `"large" \| "medium" \| "small"` | Size of the improvement. |
| `reasoning` | `string` | Why this priority. |
| `triagedAt` | `string` (ISO) | Timestamp. |
| `model` | `string` | Model used for triage. |

### `Revalidation` (set by `slopsec revalidate`)

| Field | Type | Purpose |
|---|---|---|
| `verdict` | `"true-positive" \| "false-positive" \| "fixed" \| "uncertain" \| "accepted-risk" \| "duplicate"` | Re-checked verdict. |
| `reasoning` | `string` | Why this verdict. Includes git-history evidence if `fixed`. |
| `adjustedSeverity` | `Severity?` | Set if revalidation re-rates the finding. |
| `revalidatedAt` | `string` (ISO) | Timestamp. |
| `runId` | `string` | runId of the revalidate run. |
| `model` | `string` | Model used. |

### `AnalysisEntry`

One per AI investigation of this file. Append-only — nothing is ever
deleted.

| Field | Type | Purpose |
|---|---|---|
| `runId` | `string` | The producing run. |
| `investigatedAt` | `string` (ISO) | Timestamp. |
| `durationMs` | `number` | Wall-clock total. |
| `durationApiMs` | `number?` | API time only (excludes process orchestration). |
| `agentType` | `string` | `claude-agent-sdk` or `codex`. |
| `model` | `string` | Model identifier. |
| `modelConfig` | `Record<string, unknown>` | Provider-specific settings echoed back. |
| `agentSessionId` | `string?` | The agent's session/thread id, for reproducing or replaying. |
| `findingCount` | `number` | Findings produced in this entry. |
| `numTurns` | `number?` | Conversation turn count. |
| `costUsd` | `number?` | Estimated USD cost. |
| `usage` | `{ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens }?` | Token accounting. |
| `refusal` | `RefusalReport?` | See [models](models.md#refusals). |
| `codexStderr` | `string?` | Captured codex stderr when an investigation produced 0 output tokens (forensic only). |
| `reinvestigateMarker` | `number?` | Wave marker from `--reinvestigate <N>`. |

### `RefusalReport`

| Field | Type | Purpose |
|---|---|---|
| `refused` | `boolean` | True if the agent skipped or declined any part of the investigation. |
| `reason` | `string?` | Free-form reason if `refused`. |
| `skipped` | `Array<{ filePath?: string; reason: string }>?` | Per-file skip reasons. |
| `raw` | `string?` | Trimmed raw model response to the follow-up question, for debugging. |

### `gitInfo` (set by `slopsec enrich`)

| Field | Type | Purpose |
|---|---|---|
| `recentCommitters` | `Array<{ name, email, date }>` | Top contributors over the file's recent history. |
| `enrichedAt` | `string` (ISO) | Last enrich timestamp. |
| `ownership` | `OwnershipData?` | If an ownership plugin is active, structured ownership/escalation data. |

### `status` lifecycle

```
pending     -- scan finished, awaits AI
   ↓
processing  -- a run is currently investigating (lockedByRunId set)
   ↓
analyzed    -- AnalysisEntry appended; findings updated
```

`error` is set if the agent crashed mid-investigation. Re-running
`process` will retry `error` and `pending` files.

## `runs/<runId>.json` — RunMeta

One per `scan` / `process` / `revalidate` invocation. Used for status
reporting (`slopsec status`) and for filtering exports by run.

| Field | Type | Purpose |
|---|---|---|
| `runId` | `string` | `<YYYYMMDDHHMMSS>-<rand4>`. Sortable. |
| `projectId` | `string` | Owning project. |
| `rootPath` | `string` | Resolved root for the run. |
| `createdAt` | `string` (ISO) | Run start. |
| `completedAt` | `string?` (ISO) | Run end (absent while running). |
| `type` | `"scan" \| "process" \| "revalidate"` | Stage. |
| `phase` | `"running" \| "done" \| "error"` | Terminal status. |
| `scannerConfig` | `{ source, fileCount }?` | Set on scan runs. |
| `processorConfig` | `{ agentType, model, modelConfig }?` | Set on process / revalidate runs. |
| `stats` | `object` | Counters: filesScanned, filesProcessed, findingsCount, totalCostUsd, truePositives, falsePositives, … |

## reports/

Generated by `slopsec report`: one Markdown file and one JSON file for each focus. Re-running `report` overwrites; nothing here is incremental.

## Reading data/ directly

The append-only model means a few patterns work well:

- **Find every confirmed `HIGH` finding for a focus**:
  ```bash
  jq -r '. as $r | $r.findings[] | select(.revalidation.verdict=="true-positive") | select(.severity=="HIGH") | [$r.filePath, .severity, .title] | @tsv' data/<id>--<focus>/files/**/*.json
  ```
- **Total spend on a focus**:
  ```bash
  jq -s 'map(.analysisHistory[].costUsd // 0) | add' data/<id>--<focus>/files/**/*.json
  ```
- **Files still pending after a run**:
  ```bash
  jq -r 'select(.status=="pending") | .filePath' data/<id>--<focus>/files/**/*.json
  ```

For richer queries, prefer `npx slopsec export`. It applies the same filters
as the rest of the CLI and prints only JSON to stdout, so you can pipe it:

```bash
npx slopsec export --min-severity HIGH | jq -r '.[].title'
```
