// --- Run tracking ---

export interface RunMeta {
  runId: string;
  projectId: string;
  rootPath: string;
  createdAt: string;
  completedAt?: string;
  type: "scan" | "process" | "revalidate";
  phase: "running" | "done" | "error";
  /**
   * OS process id of the run owner, captured at `createRunMeta`. Combined
   * with `hostname` it lets `isReclaimableLock` detect crashed runs
   * (SIGKILL / OOM / power loss) on the same host immediately, instead of
   * waiting out the 1h `STALE_LOCK_MS` for `phase === "running"` runs that
   * will never call `completeRun`.
   */
  pid?: number;
  /**
   * Hostname of the machine the run was started on. PID liveness is only
   * meaningful on the same host; cross-host stale runs still fall back to
   * the timestamp-based staleness check.
   */
  hostname?: string;
  scannerConfig?: {
    /**
     * Where the file list came from. Free-form label like "focus:slop",
     * "git-diff:origin/main", or "files:cli".
     */
    source?: string;
    /** Number of files in the list. */
    fileCount?: number;
  };
  processorConfig?: {
    agentType: string;
    model: string;
    modelConfig: Record<string, unknown>;
    /**
     * Origin label when the file list was passed in (`process --diff`):
     * "git-diff:origin/main", "files:cli", "files-from:-", etc. Absent when
     * the run took its work from the queue.
     */
    source?: string;
  };
  stats: {
    filesScanned?: number;
    filesProcessed?: number;
    findingsCount?: number;
    totalCostUsd?: number;
    totalInputTokens?: number;
    totalOutputTokens?: number;
    totalDurationMs?: number;
    findingsRevalidated?: number;
    truePositives?: number;
    falsePositives?: number;
    fixed?: number;
    uncertain?: number;
    duplicates?: number;
  };
}

// --- Analysis entry (append-only history in FileRecord) ---

export interface RefusalReport {
  refused: boolean;
  reason?: string;
  skipped?: Array<{ filePath?: string; reason: string }>;
  /** Raw model response to the follow-up question (trimmed), for debugging */
  raw?: string;
}

export interface AnalysisEntry {
  runId: string;
  investigatedAt: string;
  durationMs: number;
  durationApiMs?: number;
  agentType: string;
  model: string;
  modelConfig: Record<string, unknown>;
  agentSessionId?: string;
  findingCount: number;
  numTurns?: number;
  /**
   * Which run-type produced this entry. `process` = an investigation run
   * appended findings to the file; `revalidate` = a revalidation run
   * applied verdicts to existing findings (no new findings expected).
   *
   * The `--reinvestigate <N>` filter in `process()` and the sandbox
   * partitioner explicitly ignore entries where `phase === "revalidate"`
   * — a revalidate pass shouldn't count as "this file has already been
   * processed by this agent for wave N".
   */
  phase?: "process" | "revalidate";
  /**
   * Per-file share of batch-level cost. The agent reports cost / tokens
   * for the whole batch (one API call covers N files); we divide evenly
   * so summing per-file entries gives the correct run total.
   */
  costUsd?: number;
  /**
   * Per-file share of batch-level token usage. Same divide-by-N split
   * as `costUsd`.
   */
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
  };
  refusal?: RefusalReport;
  /**
   * Tail of codex CLI stderr captured by our wrapper when an investigation
   * produced 0 output tokens (gateway soft-fail / silent failure). Used
   * for forensic debugging; truncated to ~3000 chars.
   */
  codexStderr?: string;
  /**
   * The `--reinvestigate <N>` value the run was started with — recorded as
   * a wave/generation marker. Re-running with the same N skips files that
   * already have a productive analysis bearing this marker for the same
   * agent. Absent on first-time analyses (status=pending) and on runs
   * started with bare `--reinvestigate` (no number).
   */
  reinvestigateMarker?: number;
}

// --- Finding (produced by processor agent) ---

export type Severity = "HIGH" | "MEDIUM" | "LOW";
export const SEVERITY_ORDER: Record<Severity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
export type Confidence = "high" | "medium" | "low";

export type RevalidationVerdict =
  | "true-positive"
  | "false-positive"
  | "fixed"
  | "uncertain"
  // Manual marker (the agent never sets this): real true-positive that
  // the team has consciously chosen to accept. Hidden from PR comments and
  // default reports, like `false-positive`.
  | "accepted-risk"
  // The agent flagged this finding as a duplicate of another finding in
  // the same file. The canonical one keeps its real verdict; duplicates
  // point at it via `duplicateOf` (the primary's `findingId`). The processor
  // enforces that the primary itself is not a duplicate so each
  // equivalence class has exactly one non-duplicate.
  | "duplicate";

export interface Revalidation {
  verdict: RevalidationVerdict;
  reasoning: string;
  adjustedSeverity?: Severity;
  /**
   * Set iff `verdict === "duplicate"`. The `findingId` of the primary
   * finding, whose verdict is the canonical one for the underlying issue.
   */
  duplicateOf?: string;
  revalidatedAt: string;
  runId: string;
  model: string;
}

export type TriagePriority = "P0" | "P1" | "P2" | "skip";

export interface Triage {
  priority: TriagePriority;
  changeRisk: "low" | "medium" | "high";
  win: "large" | "medium" | "small";
  reasoning: string;
  triagedAt: string;
  model: string;
}

export interface Finding {
  /**
   * Stable, deterministic identifier: `finding_` + sha256 prefix of
   * (projectId, normalized filePath, original title). This is the
   * primary identity used by the revalidation response contract; titles
   * are human-readable context only.
   *
   * Unset only on agent output that `process()` has not stamped yet. A
   * loaded record always has it (see `ensureFindingIds`).
   */
  findingId?: string;
  severity: Severity;
  category: string;
  title: string;
  description: string;
  lineNumbers: number[];
  recommendation: string;
  confidence: Confidence;
  triage?: Triage;
  revalidation?: Revalidation;
  /**
   * The run that first surfaced this finding (the one that appended it
   * to `FileRecord.findings`). Set once at append time and never updated
   * — re-runs that re-report the same signature get deduped, so this
   * stays bound to the original discovery.
   *
   * Unset only on agent output that `process()` has not stamped yet.
   */
  producedByRunId?: string;
}

// --- Ownership oracle types ---

export interface OwnershipContributor {
  email: string;
  name: string;
  github_username: string;
  score: number;
  context: string;
  last_contrib: string;
}

export interface OwnershipEscalationTeam {
  name: string;
  slug: string;
  source: string;
  escalation_path_id: string;
  slack_channel_id: string | null;
  manager: {
    email: string;
    slack_user_id: string;
  };
  current_oncall: {
    name: string;
    email: string;
    slack_user_id: string;
    github_username: string;
  };
}

export interface OwnershipApprover {
  owner: string;
  owner_type: string;
  pattern: string | null;
  is_primary: boolean;
  is_direct: boolean;
}

export interface OwnershipData {
  contributors: OwnershipContributor[];
  escalationTeams: OwnershipEscalationTeam[];
  approvers: OwnershipApprover[];
  fetchedAt: string;
}

// --- FileRecord: the core per-file accumulator ---

export type FileStatus = "pending" | "processing" | "analyzed" | "error";

export interface FileRecord {
  filePath: string;
  projectId: string;

  lastScannedAt: string;
  lastScannedRunId: string;
  fileHash: string;

  // Analysis results — latest findings + history
  findings: Finding[];
  analysisHistory: AnalysisEntry[];

  // Git enrichment
  gitInfo?: {
    recentCommitters: { name: string; email: string; date: string }[];
    enrichedAt: string;
    // Ownership oracle data (primary source when available)
    ownership?: OwnershipData;
  };

  // Status & locking
  status: FileStatus;
  lockedByRunId?: string;
  /**
   * ISO timestamp when `status` last transitioned to `processing` and
   * `lockedByRunId` was set. Used by the work selector to decide when
   * a `processing` record from another run is reclaimable: only when
   * the lock is older than `STALE_LOCK_MS` AND the locking run's
   * RunMeta is `done` / `error` / missing. Without this, two
   * overlapping `process()` runs could both pick up the same record
   * and clobber each other's findings on write.
   *
   * Cleared when the file is unlocked.
   */
  lockedAt?: string;
}

// --- Project config ---

export interface ProjectConfig {
  projectId: string;
  rootPath: string;
  createdAt: string;
  githubUrl?: string;
  /** Focus these results belong to. Absent for a base project, which holds none. */
  focus?: string;
}
