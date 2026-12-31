import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dataDir,
  defaultConcurrency,
  type FileRecord,
  getConfig,
  loadAllFileRecords,
} from "@slopsec/core";
import {
  type AgentProgress,
  type ProcessProgress,
  process as processFiles,
  RunPool,
} from "@slopsec/processor";
import { queueFiles } from "@slopsec/scanner";
import { buildAgentConfig } from "../agent-config.js";
import { resolveDefaultModel } from "../agent-defaults.js";
import { atomicWriteFileSync } from "../atomic-file.js";
import { DEFAULT_MODEL_ROUTE } from "../auth/cliproxy.js";
import {
  type ConnectionVerificationCheckpoint,
  ensureConnectedWorkspace,
} from "../auth/ensure-connected-workspace.js";
import type { ModelRoute } from "../auth/model-route.js";
import { ensureFocusProject, filesForFocus, type ResolvedFocus, resolveFocuses } from "../focus.js";
import { loadConfig } from "../load-config.js";
import { reconcileAiGatewayDefaultsForRoute } from "../preflight.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { EMPTY_FOCUS_HINT } from "./focus-prompt.js";
import { ensureWorkspaceInstall, type SupportedPackageManager } from "./install.js";
import { INFO_SETUP_INCOMPLETE_MARKER, summarizeForFocus } from "./project-summary.js";
import { SetupProtocolError } from "./protocol.js";
import { phaseLabel, type SetupReporter } from "./reporter.js";
import {
  completePhase,
  createSetupState,
  digest,
  failPhase,
  isCheckpointCurrent,
  readSetupState,
  type SetupPhase,
  type SetupState,
  type SetupThrough,
  startPhase,
  writeSetupState,
} from "./state.js";
import { reconcileWorkspaceConfig } from "./workspace-config.js";

export interface SetupConnectionResult {
  verification: Record<string, unknown>;
  modelAuth?: ModelRoute;
}

export interface SetupWorkflowOptions {
  workspaceDir?: string;
  projectId: string;
  projectRoot: string;
  agent?: string;
  model?: string;
  thinkingLevel?: string;
  modelRoute?: ModelRoute;
  packageManager?: SupportedPackageManager;
  skipInstall?: boolean;
  nonInteractive?: boolean;
  teamId?: string;
  vercelProjectId?: string;
  allowProjectCreate?: boolean;
  vercelProjectName?: string;
  concurrency?: number;
  through?: SetupThrough;
  /** What to pursue: a name, a comma-separated list, or `all`. Defaults to defaultFocus. */
  focus?: string;
  /** Review at most this many files for each focus in this run. */
  limit?: number;
  maxCostUsd?: number;
  maxDurationMs?: number;
  signal?: AbortSignal;
  onLog?: (message: string) => void;
  reporter?: SetupReporter;
  services?: Partial<SetupWorkflowServices>;
}

export interface SetupWorkflowServices {
  install: typeof ensureWorkspaceInstall;
  connect: (
    options: SetupWorkflowOptions,
    previous?: Record<string, unknown>,
  ) => Promise<SetupConnectionResult>;
  summarize: typeof summarizeForFocus;
  focusFiles: typeof filesForFocus;
  queueFiles: typeof queueFiles;
  process: typeof processFiles;
  loadRecords: (projectId: string) => FileRecord[];
}

export interface ReviewTotals {
  analysisCount: number;
  findingCount: number;
  findingsBySeverity: Record<string, number>;
  costUsd: number;
}

export interface GoalResult {
  name: string;
  /** Where the goal's results are stored. */
  projectId: string;
  remainingFiles: number;
  processRunId?: string;
  process?: ReviewTotals;
}

export interface SetupWorkflowResult {
  state: SetupState;
  completed: boolean;
  stoppedAfter: SetupThrough;
  /** Empty when the run stopped before the review started. */
  goals: GoalResult[];
  /** Totals across every goal. Set when the review ran. */
  process?: ReviewTotals;
}

/**
 * Checkpoint one piece of work. Each goal has its own state, so goals can be
 * in the same phase at once.
 */
async function checkpointed<T>(
  state: SetupState,
  phase: SetupPhase,
  inputDigest: string,
  work: () => Promise<T> | T,
): Promise<T> {
  startPhase(state, phase, inputDigest, `${state.projectId}:${phase}:${inputDigest.slice(0, 12)}`);
  try {
    const value = await work();
    completePhase(state, phase, digest(value ?? null));
    return value;
  } catch (error) {
    failPhase(state, phase, error);
    throw error;
  }
}

async function runPhase<T>(
  reporter: SetupReporter,
  phase: SetupPhase,
  work: () => Promise<T>,
  label = phaseLabel(phase),
): Promise<T> {
  const startedAt = Date.now();
  reporter.emit({ type: "phase-start", phase, label });
  try {
    const value = await work();
    reporter.emit({ type: "phase-complete", phase, durationMs: Date.now() - startedAt });
    return value;
  } catch (error) {
    reporter.emit({ type: "phase-error", phase, message: errorMessage(error) });
    throw error;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `goal` is set when several run at once, so each line says which one it is about. */
function reportAgentProgress(
  reporter: SetupReporter,
  phase: "info" | "process",
  progress: AgentProgress,
  goal: string | undefined,
): void {
  const message = goal ? `[${goal}] ${progress.message}` : progress.message;
  if (progress.type === "tool_use" || progress.type === "thinking") {
    const level = progress.type === "tool_use" ? "info" : "debug";
    reporter.emit({ type: "log", phase, level, message });
  } else {
    reporter.emit({ type: "progress", phase, message });
  }
}

function reportProcessProgress(
  reporter: SetupReporter,
  progress: ProcessProgress,
  goal: string | undefined,
): void {
  if (progress.type === "agent_progress" && progress.agentProgress) {
    const { type } = progress.agentProgress;
    if (type === "tool_use" || type === "thinking") {
      reportAgentProgress(reporter, "process", { type, message: progress.message }, goal);
      return;
    }
  }
  const current = progress.batchIndex === undefined ? undefined : progress.batchIndex + 1;
  if (!goal) {
    reporter.emit({
      type: "progress",
      phase: "process",
      current,
      total: progress.totalBatches,
      message: progress.message,
    });
    return;
  }
  reporter.emit({ type: "progress", phase: "process", message: `[${goal}] ${progress.message}` });
  if (progress.type === "batch_started" && current !== undefined) {
    reporter.emit({
      type: "metrics",
      phase: "process",
      values: { [goal]: `batch ${current} of ${progress.totalBatches}` },
    });
  }
}

function previousConnection(state: SetupState): Record<string, unknown> | undefined {
  return state.connection && typeof state.connection === "object" ? state.connection : undefined;
}

function installFingerprint(workspaceDir: string): string {
  const manifest = fs.readFileSync(path.join(workspaceDir, "package.json"), "utf8");
  let localArtifacts: string | undefined;
  try {
    const dependency = JSON.parse(manifest).dependencies?.slopsec;
    if (typeof dependency === "string" && dependency.startsWith("file:")) {
      const packageRoot = fileURLToPath(dependency);
      localArtifacts = digest(
        ["dist/cli.mjs", "dist/config.mjs"].map((relative) =>
          fs.readFileSync(path.join(packageRoot, relative)),
        ),
      );
    }
  } catch {
    // Installation reports malformed manifests or missing local artifacts with
    // its normal actionable error; the manifest still invalidates the phase.
  }
  return digest({ manifest, localArtifacts });
}

interface Goal extends ResolvedFocus {
  state: SetupState;
  filePaths: string[];
}

/** What the run produced, read back from the records it wrote. */
function reviewTotals(records: FileRecord[], runId: string): ReviewTotals {
  const history = records.flatMap((record) =>
    record.analysisHistory.filter((entry) => entry.runId === runId),
  );
  const findings = records.flatMap((record) =>
    record.findings.filter((finding) => finding.producedByRunId === runId),
  );
  const findingsBySeverity: Record<string, number> = {};
  for (const { severity } of findings) {
    findingsBySeverity[severity] = (findingsBySeverity[severity] ?? 0) + 1;
  }
  return {
    analysisCount: history.length,
    findingCount: findings.length,
    findingsBySeverity,
    costUsd: history.reduce((total, entry) => total + (entry.costUsd ?? 0), 0),
  };
}

function sumTotals(totals: ReviewTotals[]): ReviewTotals {
  const sum: ReviewTotals = {
    analysisCount: 0,
    findingCount: 0,
    findingsBySeverity: {},
    costUsd: 0,
  };
  for (const part of totals) {
    sum.analysisCount += part.analysisCount;
    sum.findingCount += part.findingCount;
    sum.costUsd += part.costUsd;
    for (const [severity, count] of Object.entries(part.findingsBySeverity)) {
      sum.findingsBySeverity[severity] = (sum.findingsBySeverity[severity] ?? 0) + count;
    }
  }
  return sum;
}

/**
 * Review the repository for every chosen goal: summarize the project, queue
 * the files each goal covers, and review them. The goals move through each
 * phase together and share one pool, so the concurrency and cost limits apply
 * to the run as a whole. A goal that fails drops out and the others continue.
 */
async function reviewGoals(context: {
  options: SetupWorkflowOptions;
  projectRoot: string;
  agentConfig: Record<string, unknown>;
  state: SetupState;
  reporter: SetupReporter;
  services: SetupWorkflowServices;
  signal: AbortSignal;
  assertWithinDuration: () => void;
}): Promise<SetupWorkflowResult> {
  const { options, projectRoot, agentConfig, state, reporter, services, signal } = context;
  const { agent } = state;
  const chosen = resolveFocuses(options.projectId, options.focus);
  const failures: { focus: string; error: unknown }[] = [];

  let goals: Goal[] = [];
  for (const resolved of chosen) {
    const { projectId, focus } = resolved;
    ensureFocusProject(resolved, projectRoot, { copyInfo: false });
    // Check before the summary, so a goal with nothing to read costs nothing.
    const filePaths = await services.focusFiles(focus, projectId, projectRoot);
    if (filePaths.length === 0) {
      const message = `No files match "${focus}". ${EMPTY_FOCUS_HINT[focus] ?? ""}`.trim();
      if (chosen.length === 1) throw new Error(message);
      reporter.emit({ type: "log", phase: "info", level: "warn", message: `Skipping: ${message}` });
      continue;
    }
    const own =
      readSetupState(projectId) ??
      createSetupState({
        projectId,
        targetRoot: projectRoot,
        agentType: agent.type,
        model: agent.model,
      });
    own.agent = agent;
    goals.push({ ...resolved, state: own, filePaths });
  }
  if (goals.length === 0) throw new Error("No files match any of the chosen goals.");

  const many = goals.length > 1;
  const tag = (goal: Goal) => (many ? goal.focus : undefined);
  const pool = new RunPool({
    concurrency: options.concurrency ?? defaultConcurrency(),
    maxCostUsd: options.maxCostUsd,
  });
  const pending = (goal: Goal) =>
    services.loadRecords(goal.projectId).filter((record) => record.status !== "analyzed").length;

  /** Run a phase for the goals that need it. Goals that fail leave `goals`. */
  const forGoals = async (
    phase: SetupPhase,
    selected: Goal[],
    input: (goal: Goal) => string,
    work: (goal: Goal) => Promise<unknown>,
  ): Promise<void> => {
    const label = phaseLabel(
      phase,
      goals.map(({ focus }) => focus),
    );
    await runPhase(
      reporter,
      phase,
      async () => {
        const settled = await Promise.allSettled(
          selected.map((goal) => checkpointed(goal.state, phase, input(goal), () => work(goal))),
        );
        for (const [i, outcome] of settled.entries()) {
          if (outcome.status === "fulfilled") continue;
          const goal = selected[i];
          failures.push({ focus: goal.focus, error: outcome.reason });
          goals = goals.filter((other) => other !== goal);
          if (many) {
            const message = `[${goal.focus}] ${errorMessage(outcome.reason)}`;
            reporter.emit({ type: "log", phase, level: "warn", message });
          }
        }
        if (goals.length === 0 || signal.aborted) throwFailures(failures);
      },
      label,
    );
  };
  const result = (stoppedAfter: SetupThrough): SetupWorkflowResult => {
    if (failures.length > 0) throwFailures(failures);
    return {
      state,
      completed: stoppedAfter === "process",
      stoppedAfter,
      goals: goals.map((goal) => ({
        name: goal.focus,
        projectId: goal.projectId,
        remainingFiles: pending(goal),
      })),
    };
  };

  // An existing summary is kept, because it may hold measurements.
  const infoPath = (goal: Goal) => path.join(path.resolve(dataDir(goal.projectId)), "INFO.md");
  const unsummarized = goals.filter((goal) => {
    const file = infoPath(goal);
    return (
      !fs.existsSync(file) || fs.readFileSync(file, "utf8").includes(INFO_SETUP_INCOMPLETE_MARKER)
    );
  });
  if (unsummarized.length === 0) {
    reporter.emit({ type: "phase-skip", phase: "info", reason: "project summary is current" });
  } else {
    await forGoals(
      "info",
      unsummarized,
      (goal) => digest({ focus: goal.focus, agent }),
      async (goal) => {
        const summary = await pool.run(goal.projectId, () =>
          services.summarize({
            projectId: goal.baseId,
            focus: goal.focus,
            projectRoot,
            agentType: agent.type,
            agentConfig,
            signal,
            onProgress: (progress) => reportAgentProgress(reporter, "info", progress, tag(goal)),
          }),
        );
        atomicWriteFileSync(infoPath(goal), `${summary}\n`);
      },
    );
  }
  context.assertWithinDuration();
  if (options.through === "summary") return result("summary");

  await forGoals(
    "queue",
    goals,
    (goal) => digest(goal.filePaths),
    (goal) =>
      services.queueFiles({
        projectId: goal.projectId,
        root: projectRoot,
        filePaths: goal.filePaths,
        source: `focus:${goal.focus}`,
      }),
  );
  const waiting = new Map(goals.map((goal) => [goal, pending(goal)]));
  for (const [goal, left] of waiting) {
    const covered = goal.filePaths.length;
    reporter.emit({
      type: "metrics",
      phase: "queue",
      values: many
        ? { [goal.focus]: `${covered} files, ${left} to review` }
        : { "files covered": covered, "left to review": left },
    });
  }
  if (options.through === "queue") return result("queue");

  const unreviewed = goals.filter((goal) => waiting.get(goal) || !goal.state.processRunId);
  if (unreviewed.length === 0) {
    reporter.emit({ type: "phase-skip", phase: "process", reason: "every file is reviewed" });
  } else {
    await forGoals(
      "process",
      unreviewed,
      (goal) => digest({ agent, waiting: waiting.get(goal) }),
      async (goal) => {
        const run = await services.process({
          projectId: goal.projectId,
          agentType: agent.type,
          config: agentConfig,
          pool,
          limit: options.limit,
          signal,
          onProgress: (progress) => reportProcessProgress(reporter, progress, tag(goal)),
        });
        goal.state.processRunId = run.runId;
        writeSetupState(goal.state);
        context.assertWithinDuration();
        if (run.costLimitReached) throw costLimitError(run.costLimitReached);
        if (run.errorBatchCount > 0) {
          throw new Error(`AI processing completed with ${run.errorBatchCount} failed batch(es)`);
        }
      },
    );
  }

  const finished = result("process");
  const reviewed = finished.goals.map((goal, i): GoalResult & { process: ReviewTotals } => {
    const processRunId = goals[i].state.processRunId!;
    const records = services.loadRecords(goal.projectId);
    return { ...goal, processRunId, process: reviewTotals(records, processRunId) };
  });
  return {
    ...finished,
    goals: reviewed,
    process: sumTotals(reviewed.map((goal) => goal.process)),
  };
}

function costLimitError(limit: { limitUsd: number; actualUsd: number }): SetupProtocolError {
  return new SetupProtocolError({
    code: "COST_LIMIT_REACHED",
    kind: "limit",
    message: `The review reached the $${limit.limitUsd.toFixed(2)} cost limit and stopped at a resumable checkpoint.`,
    details: limit,
  });
}

/** A shared limit stops every goal, so report it once. Otherwise name each goal. */
function throwFailures(failures: { focus: string; error: unknown }[]): never {
  const limit = failures.find(({ error }) => error instanceof SetupProtocolError);
  if (limit) throw limit.error;
  if (failures.length === 1) {
    const [{ focus, error }] = failures;
    throw error instanceof Error ? error : new Error(`${focus}: ${String(error)}`);
  }
  throw new Error(
    `${failures.length} goals failed. Run setup again to retry them; finished work is kept.\n` +
      failures.map(({ focus, error }) => `  ${focus}: ${errorMessage(error)}`).join("\n"),
  );
}

function stoppedEarly(state: SetupState, stoppedAfter: SetupThrough): SetupWorkflowResult {
  return { state, completed: false, stoppedAfter, goals: [] };
}

export async function runSetupWorkflow(
  options: SetupWorkflowOptions,
): Promise<SetupWorkflowResult> {
  const workspaceDir = path.resolve(options.workspaceDir ?? process.cwd());
  const projectRoot = path.resolve(options.projectRoot);
  const fallbackLog = options.onLog ?? console.log;
  const reporter: SetupReporter =
    options.reporter ??
    ({
      interactive: false,
      emit(event) {
        if (event.type === "phase-start") fallbackLog(event.label);
        if (event.type === "phase-skip") fallbackLog(`✓ ${event.reason}`);
        if (event.type === "log" && event.level !== "debug") fallbackLog(event.message);
      },
      async suspend(work) {
        return await work();
      },
      async close() {},
    } satisfies SetupReporter);
  const log = (message: string, phase?: SetupPhase, level: "debug" | "info" | "warn" = "info") =>
    reporter.emit({ type: "log", phase, level, message });
  const services: SetupWorkflowServices = {
    install: ensureWorkspaceInstall,
    connect: async (setupOptions, previous) => {
      const agentType = resolveAgentType(setupOptions.agent);
      const result = await ensureConnectedWorkspace({
        workspaceDir,
        interactive: !setupOptions.nonInteractive,
        modelRoute: setupOptions.modelRoute ?? DEFAULT_MODEL_ROUTE,
        agentTypes: [agentType],
        env: process.env,
        teamId: setupOptions.teamId,
        projectId: setupOptions.vercelProjectId,
        allowCreate: setupOptions.allowProjectCreate,
        projectName: setupOptions.vercelProjectName,
        previous: previous as unknown as ConnectionVerificationCheckpoint | undefined,
        onLog: (message) => log(message, "login"),
        dependencies: {},
      });
      return {
        verification: result.verification as unknown as Record<string, unknown>,
        modelAuth: result.modelAuth,
      };
    },
    summarize: summarizeForFocus,
    focusFiles: filesForFocus,
    queueFiles,
    process: processFiles,
    loadRecords: loadAllFileRecords,
    ...options.services,
  };

  const durationController = new AbortController();
  const durationTimer =
    options.maxDurationMs !== undefined
      ? setTimeout(() => durationController.abort(), options.maxDurationMs)
      : undefined;
  durationTimer?.unref();
  const workflowSignal = options.signal
    ? AbortSignal.any([options.signal, durationController.signal])
    : durationController.signal;
  const durationLimitError = () =>
    new SetupProtocolError({
      code: "DURATION_LIMIT_REACHED",
      kind: "limit",
      message: `Setup reached its ${options.maxDurationMs}ms duration limit and stopped at a resumable checkpoint.`,
      details: { maxDurationMs: options.maxDurationMs },
    });
  const assertWithinDuration = () => {
    if (durationController.signal.aborted) throw durationLimitError();
  };

  const originalCwd = process.cwd();
  process.chdir(workspaceDir);
  try {
    const existingState = readSetupState(options.projectId);
    const agentType = resolveAgentType(options.agent ?? existingState?.agent.type);
    const previousModel =
      existingState?.agent.type === agentType ? existingState.agent.model : undefined;
    const model =
      options.model ??
      previousModel ??
      (await resolveDefaultModel(
        agentType,
        options.modelRoute ??
          (existingState?.connection as { route?: ModelRoute } | undefined)?.route ??
          (getConfig()?.ai as ModelRoute | undefined),
      ));
    const thinkingLevel = options.thinkingLevel ?? existingState?.agent.thinkingLevel;
    const state =
      existingState ??
      createSetupState({
        projectId: options.projectId,
        targetRoot: projectRoot,
        agentType,
        model,
        thinkingLevel,
      });
    state.agent = { type: agentType, model, ...(thinkingLevel ? { thinkingLevel } : {}) };
    if (reporter.logPath) {
      state.setupLogPath = path.relative(workspaceDir, reporter.logPath).replaceAll(path.sep, "/");
      writeSetupState(state);
    }

    const scaffoldInput = digest({ workspaceDir, projectRoot, projectId: options.projectId });
    if (!isCheckpointCurrent(state, "scaffold", scaffoldInput)) {
      await runPhase(reporter, "scaffold", () =>
        checkpointed(state, "scaffold", scaffoldInput, () => true),
      );
    } else {
      reporter.emit({ type: "phase-skip", phase: "scaffold", reason: "workspace is current" });
    }

    const installInput = installFingerprint(workspaceDir);
    if (
      !isCheckpointCurrent(state, "install", installInput, () =>
        fs.existsSync("node_modules/slopsec"),
      )
    ) {
      await runPhase(reporter, "install", () =>
        checkpointed(state, "install", installInput, () =>
          services.install({
            workspaceDir,
            packageManager: options.packageManager,
            skipInstall: options.skipInstall,
            force: true,
            onOutput: (line, stream) => log(`${stream}: ${line}`, "install", "debug"),
            onProgress: (progress) =>
              reporter.emit({ type: "progress", phase: "install", ...progress }),
          }),
        ),
      );
    } else {
      // Re-run the cheap probe so a deleted/corrupt node_modules cannot hide behind state.
      await services.install({
        workspaceDir,
        packageManager: options.packageManager,
        skipInstall: options.skipInstall,
        quiet: true,
      });
      reporter.emit({ type: "phase-skip", phase: "install", reason: "install is current" });
    }
    assertWithinDuration();
    if (options.through === "install") return stoppedEarly(state, "install");

    const checkpointRoute = (state.connection as { route?: ModelRoute } | undefined)?.route;
    const existingConfig =
      !options.modelRoute && !checkpointRoute ? await loadConfig(workspaceDir) : undefined;
    const route =
      options.modelRoute ??
      checkpointRoute ??
      (existingConfig?.config.ai as ModelRoute | undefined) ??
      DEFAULT_MODEL_ROUTE;
    reconcileAiGatewayDefaultsForRoute(route);
    const agentConfig = buildAgentConfig({ agentType, model, thinkingLevel, modelRoute: route });
    reconcileWorkspaceConfig(workspaceDir, route, agentType, model, thinkingLevel);

    const loaded = await loadConfig(workspaceDir);
    if (!loaded) throw new Error(`Could not load ${path.join(workspaceDir, "slopsec.config.ts")}`);

    const loginInput = digest({
      route,
      agentType,
      teamId: options.teamId,
      projectId: options.vercelProjectId,
    });
    if (!isCheckpointCurrent(state, "login", loginInput)) {
      const connected = await runPhase(reporter, "login", () =>
        checkpointed(state, "login", loginInput, () =>
          reporter.suspend(() =>
            services.connect({ ...options, modelRoute: route }, previousConnection(state)),
          ),
        ),
      );
      state.connection = connected.verification;
      writeSetupState(state);
    } else {
      // Rehydrate credentials every process; the auth layer reuses the fresh verification checkpoint.
      const connected = await reporter.suspend(() =>
        services.connect({ ...options, modelRoute: route }, previousConnection(state)),
      );
      state.connection = connected.verification;
      writeSetupState(state);
      reporter.emit({
        type: "phase-skip",
        phase: "login",
        reason: "model access is current",
      });
    }
    assertWithinDuration();
    if (options.through === "login") return stoppedEarly(state, "login");

    return await reviewGoals({
      options,
      projectRoot,
      agentConfig,
      state,
      reporter,
      services,
      signal: workflowSignal,
      assertWithinDuration,
    });
  } catch (error) {
    if (durationController.signal.aborted && !(error instanceof SetupProtocolError)) {
      throw durationLimitError();
    }
    throw error;
  } finally {
    if (durationTimer) clearTimeout(durationTimer);
    process.chdir(originalCwd);
  }
}
