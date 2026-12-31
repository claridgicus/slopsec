import fs from "node:fs";
import path from "node:path";
import { defaultConcurrency } from "@slopsec/core";
import { process as processRun, RunPool } from "@slopsec/processor";
import { queueFiles } from "@slopsec/scanner";
import { buildAgentConfig } from "../agent-config.js";
import { resolveDefaultModel } from "../agent-defaults.js";
import { resolveFiles } from "../file-sources.js";
import {
  ensureFocusProject,
  filesForFocus,
  focusLogger,
  type ResolvedFocus,
  resolveFocuses,
  resolveScannedFocuses,
} from "../focus.js";
import { BOLD, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";
import { renderPrComment } from "../pr-comment.js";
import { applyConfiguredModelRoute, assertAgentCredential } from "../preflight.js";
import { progressLogger } from "../progress-log.js";
import { renderQuotaMessage } from "../quota-message.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import {
  resolveProjectId,
  resolveProjectIdForDirect,
  validateProjectId,
} from "../resolve-project-id.js";

function parseCsv(v: string | undefined): string[] | undefined {
  if (!v) return undefined;
  const parts = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

export async function processCommand(opts: {
  projectId?: string;
  focus?: string;
  runId?: string;
  agent?: string;
  model?: string;
  maxTurns?: number;
  thinkingLevel?: string;
  aiProvider?: string;
  aiBaseUrl?: string;
  aiApiKeyEnv?: string;
  aiHeader?: string[];
  /** Commander yields `true` when bare; string (unparsed) when an arg is provided */
  reinvestigate?: boolean | string;
  limit?: number;
  concurrency?: number;
  filter?: string;
  batchSize?: number;
  root?: string;
  manifest?: string;
  // Direct invocation flags
  diff?: string;
  diffStaged?: boolean;
  diffWorking?: boolean;
  files?: string;
  filesFrom?: string;
  /** Commander auto-injects this from `--no-ignore` (default true). */
  ignore?: boolean;
  commentOut?: string;
}) {
  const isDirectMode =
    opts.diff !== undefined ||
    !!opts.diffStaged ||
    !!opts.diffWorking ||
    !!opts.files ||
    !!opts.filesFrom;

  if (isDirectMode) {
    return processDirectMode(opts);
  }
  return processStandardMode(opts);
}

/** `--concurrency` is the total for the run, however many focuses share it. */
function createPool(concurrency: number | undefined): RunPool {
  return new RunPool({ concurrency: concurrency ?? defaultConcurrency() });
}

async function resolveAgent(opts: Parameters<typeof processCommand>[0]) {
  const agentType = resolveAgentType(opts.agent);
  const resolvedRoute =
    !opts.aiApiKeyEnv && !opts.aiBaseUrl ? await applyConfiguredModelRoute(agentType) : undefined;
  const model = opts.model ?? (await resolveDefaultModel(agentType, resolvedRoute?.route));
  const config = buildAgentConfig({ ...opts, agentType, model, modelRoute: resolvedRoute?.route });
  if (!resolvedRoute) assertAgentCredential(agentType, { aiApiKeyEnv: opts.aiApiKeyEnv });
  return { agentType, model, config };
}

function parseReinvestigate(value: boolean | string | undefined): boolean | number | undefined {
  // Bare --reinvestigate is `true`; with a value it is a wave marker.
  if (typeof value !== "string") return value;
  const n = parseInt(value, 10);
  if (Number.isNaN(n) || n < 1) {
    throw new Error(`--reinvestigate value must be a positive integer, got "${value}"`);
  }
  return n;
}

interface FocusRun {
  focus: ResolvedFocus;
  result: Awaited<ReturnType<typeof processRun>>;
}

/** Review every focus at once. One failing focus doesn't stop the others. */
async function runFocuses(
  focuses: ResolvedFocus[],
  start: (
    focus: ResolvedFocus,
    onProgress: ReturnType<typeof progressLogger>,
  ) => Promise<FocusRun["result"]>,
): Promise<{ runs: FocusRun[]; failed: boolean }> {
  const many = focuses.length > 1;
  const settled = await Promise.allSettled(
    focuses.map((focus) => start(focus, progressLogger(focusLogger(focus.focus, many)))),
  );
  const runs: FocusRun[] = [];
  let failed = false;
  console.log();
  for (const [i, outcome] of settled.entries()) {
    const focus = focuses[i];
    const log = focusLogger(focus.focus, many);
    if (outcome.status === "rejected") {
      if (!many) throw outcome.reason;
      failed = true;
      log(
        `${RED}Failed: ${outcome.reason instanceof Error ? outcome.reason.message : outcome.reason}${RESET}`,
      );
      continue;
    }
    const result = outcome.value;
    runs.push({ focus, result });
    log(`${GREEN}Processing complete.${RESET} Run: ${BOLD}${result.runId}${RESET}`);
    log(`  Analyses: ${result.analysisCount}`);
    log(`  Findings: ${result.findingCount}`);
    if (result.errorBatchCount > 0) {
      failed = true;
      log(`  ${RED}Errored batches: ${result.errorBatchCount}${RESET}`);
    }
  }
  console.log();

  // Every focus uses the same credential, so one message covers them all.
  const quota = runs.find(({ result }) => result.quotaExhausted);
  if (quota?.result.quotaExhausted) {
    console.log(
      renderQuotaMessage({
        source: quota.result.quotaExhausted.source,
        rawMessage: quota.result.quotaExhausted.rawMessage,
        command: "process",
        projectId: quota.focus.baseId,
        focus: focuses.map(({ focus }) => focus).join(","),
      }),
    );
    failed = true;
  } else if (failed) {
    console.log(
      `${RED}Some batches errored — exiting 1 (agent failure, not a clean review).${RESET}`,
    );
    console.log(
      `${DIM}Files in those batches were marked status=error and will be retried on the next run.${RESET}`,
    );
  }
  return { runs, failed };
}

async function processStandardMode(opts: Parameters<typeof processCommand>[0]) {
  const focuses = resolveScannedFocuses(resolveProjectId(opts.projectId), opts.focus);
  const { baseId } = focuses[0];
  if (focuses.length > 1 && (opts.runId || opts.manifest)) {
    throw new Error("--run-id and --manifest work with one focus. Pass --focus <name>.");
  }
  const { agentType, model, config } = await resolveAgent(opts);
  const reinvestigate = parseReinvestigate(opts.reinvestigate);
  const pool = createPool(opts.concurrency);
  const names = focuses.map(({ focus }) => focus).join(",");

  console.log(`${BOLD}Processing${RESET} project ${BOLD}${baseId}${RESET}`);
  console.log(`  Focus: ${names}`);
  console.log(`  Agent: ${agentType} (${model})`);
  console.log(`  Root: ${opts.root ? `${opts.root} (override)` : focuses[0].project.rootPath}`);
  if (opts.manifest) console.log(`  Manifest: ${opts.manifest}`);
  if (opts.runId) console.log(`  Resuming run: ${opts.runId}`);
  console.log(`  Concurrency: ${pool.concurrency} batches in parallel, across every focus`);
  if (reinvestigate === true) {
    console.log(`  ${YELLOW}Re-investigating all files (--reinvestigate)${RESET}`);
  } else if (typeof reinvestigate === "number") {
    console.log(`  ${YELLOW}Re-investigating files not yet in wave ${reinvestigate}${RESET}`);
  }
  console.log();

  const { failed } = await runFocuses(focuses, ({ projectId }, onProgress) =>
    processRun({
      projectId,
      runId: opts.runId,
      // Set by the sandbox orchestrator so it can recognize this worker's
      // file locks when it releases unfinished files.
      newRunId: opts.manifest ? process.env.SLOPSEC_WORKER_RUN_ID || undefined : undefined,
      agentType,
      config,
      reinvestigate,
      limit: opts.limit,
      pool,
      filter: opts.filter,
      batchSize: opts.batchSize,
      rootPathOverride: opts.root,
      manifestPath: opts.manifest,
      onProgress,
    }),
  );
  if (failed) process.exit(1);
  console.log(`Next:`);
  console.log(`${DIM}npx slopsec report --project-id ${baseId} --focus ${names}${RESET}`);
}

/**
 * Direct invocation: scan + process a specific file list.
 *
 * Lifecycle:
 *   1. Resolve the file list (git diff / explicit files / stdin).
 *   2. Auto-create the project on disk if it isn't in slopsec.config.ts.
 *   3. For each focus, queue the listed files it covers.
 *   4. Run `process()` over those exact paths, every focus at once.
 *   5. Optionally render a PR-comment markdown.
 *   6. Exit 1 if any new finding was produced. CI gates on this.
 */
async function processDirectMode(opts: Parameters<typeof processCommand>[0]) {
  const sources = [
    opts.diff !== undefined ? "--diff" : null,
    opts.diffStaged ? "--diff-staged" : null,
    opts.diffWorking ? "--diff-working" : null,
    opts.files ? "--files" : null,
    opts.filesFrom ? "--files-from" : null,
  ].filter(Boolean) as string[];
  if (sources.length > 1) {
    throw new Error(`Conflicting file sources: ${sources.join(", ")}. Pick exactly one.`);
  }

  // Warn-and-ignore options that don't apply in direct mode. The user's
  // file list IS the filter — these flags would silently subset it
  // further, which is rarely what someone passing a diff wants.
  if (opts.reinvestigate !== undefined) {
    console.warn(
      `${YELLOW}Note: --reinvestigate is ignored in direct mode (file list is authoritative).${RESET}`,
    );
  }
  if (opts.manifest) {
    console.warn(
      `${YELLOW}Note: --manifest is ignored in direct mode; --files / --files-from / --diff* take precedence.${RESET}`,
    );
  }

  // A focus namespace isn't declared in the config, so look up its base.
  const given = opts.projectId
    ? resolveFocuses(validateProjectId(opts.projectId), opts.focus)
    : undefined;
  const { projectId, rootPath, autoCreated } = resolveProjectIdForDirect(
    given?.[0].baseId,
    opts.root,
  );
  const focuses = given ?? resolveFocuses(projectId, opts.focus);
  if (focuses.length > 1 && opts.runId) {
    throw new Error("--run-id works with one focus. Pass --focus <name>.");
  }
  const { agentType, model, config } = await resolveAgent(opts);

  const changed = resolveFiles({
    rootPath,
    diff: opts.diff,
    diffStaged: opts.diffStaged,
    diffWorking: opts.diffWorking,
    files: parseCsv(opts.files),
    filesFrom: opts.filesFrom,
    // Each focus has its own file globs, which may include tests and docs.
    noIgnore: true,
  });

  console.log(`${BOLD}Direct process${RESET} project ${BOLD}${projectId}${RESET}`);
  if (autoCreated) {
    console.log(`  ${DIM}Auto-created project at ${rootPath}${RESET}`);
  }
  console.log(`  Source: ${changed.sourceLabel}`);
  console.log(`  Agent: ${agentType} (${model})`);
  console.log(`  Root: ${rootPath}`);

  const filesByFocus = new Map<ResolvedFocus, string[]>();
  for (const focus of focuses) {
    // Commander's `--no-ignore` sets `opts.ignore` to false.
    let filePaths = changed.filePaths;
    if (opts.ignore !== false) {
      const covered = new Set(await filesForFocus(focus.focus, focus.projectId, rootPath));
      filePaths = filePaths.filter((file) => covered.has(file));
    }
    console.log(`  ${focus.focus}: ${filePaths.length} file(s)`);
    if (filePaths.length === 0) continue;
    ensureFocusProject(focus, rootPath);
    await queueFiles({
      projectId: focus.projectId,
      root: rootPath,
      filePaths,
      source: changed.sourceLabel,
    });
    filesByFocus.set(focus, filePaths);
  }
  console.log();

  if (filesByFocus.size === 0) {
    console.log(`${YELLOW}No files in ${changed.sourceLabel} are covered by this review.${RESET}`);
    console.log(`${GREEN}Nothing to process — exit 0.${RESET}`);
    return;
  }

  const pool = createPool(opts.concurrency);
  const { runs, failed } = await runFocuses([...filesByFocus.keys()], (focus, onProgress) =>
    processRun({
      projectId: focus.projectId,
      runId: opts.runId,
      agentType,
      config,
      pool,
      batchSize: opts.batchSize,
      rootPathOverride: rootPath,
      filePaths: filesByFocus.get(focus),
      source: changed.sourceLabel,
      onProgress,
    }),
  );
  // An agent that failed to run must not look like a clean review in CI.
  if (failed) process.exit(1);

  const withFindings = runs.filter(({ result }) => result.findingCount > 0);
  if (withFindings.length === 0) {
    console.log(`${GREEN}No findings.${RESET}`);
    return;
  }

  // Markdown for a workflow to post as a pull request comment.
  if (opts.commentOut) {
    const comment = withFindings
      .map(({ focus, result }) =>
        renderPrComment({
          projectId: focus.projectId,
          runId: result.runId,
          source: changed.sourceLabel,
        }),
      )
      .filter(Boolean)
      .join("\n\n---\n\n");
    if (comment) {
      const outPath = path.resolve(opts.commentOut);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, comment);
      console.log(`  ${DIM}Wrote PR comment to ${outPath}${RESET}`);
    }
  }
  const total = withFindings.reduce((sum, { result }) => sum + result.findingCount, 0);
  console.log(`${RED}${total} new finding(s) — exiting 1${RESET}`);
  process.exit(1);
}
