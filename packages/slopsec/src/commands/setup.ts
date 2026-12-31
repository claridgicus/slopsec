import path from "node:path";
import { findProject, getConfig, getConfigPath } from "@slopsec/core";
import { DEFAULT_MODEL_ROUTE } from "../auth/cliproxy.js";
import {
  type ModelProfile,
  parseModelProfile,
  resolveLatestModel,
  resolveModelProfile,
} from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import { resolveFocuses } from "../focus.js";
import { resolveProjectId } from "../resolve-project-id.js";
import { type GoalResult, runSetupWorkflow } from "../setup/coordinator.js";
import type { SupportedPackageManager } from "../setup/install.js";
import { shouldUseHeadlessMode } from "../setup/interaction.js";
import { acquireSetupLock } from "../setup/lock.js";
import { runSetupNextStep, type SetupNextStep } from "../setup/next-step.js";
import { type ModelRouteCliOptions, modelRouteFromCli } from "../setup/options.js";
import { deterministicVercelProjectName } from "../setup/project-name.js";
import {
  parseSetupOutputMode,
  type SetupOutputMode,
  SetupProtocolError,
  setSetupDocumentationWorkspace,
} from "../setup/protocol.js";
import { createSetupReporter, printSetupSummary } from "../setup/reporter.js";
import { readSetupState, type SetupThrough } from "../setup/state.js";
import { buildSetupStatus } from "../setup/status.js";

export interface SetupCommandOptions extends ModelRouteCliOptions {
  projectId?: string;
  root?: string;
  model?: string;
  modelProfile?: ModelProfile | string;
  thinkingLevel?: string;
  packageManager?: SupportedPackageManager;
  skipInstall?: boolean;
  headless?: boolean;
  nonInteractive?: boolean;
  yes?: boolean;
  vercelTeamId?: string;
  vercelProjectId?: string;
  vercelProjectName?: string;
  concurrency?: number;
  tui?: boolean;
  output?: SetupOutputMode | string;
  status?: boolean;
  through?: SetupThrough;
  focus?: string;
  limit?: number;
  maxCostUsd?: number;
  maxDurationMs?: number;
  maxDuration?: number;
}

export async function setupCommand(options: SetupCommandOptions): Promise<void> {
  setSetupDocumentationWorkspace(process.cwd());
  const headless = shouldUseHeadlessMode(options);
  const outputMode = parseSetupOutputMode(options.output);
  const projectId = resolveProjectId(options.projectId);
  const project = findProject(projectId);
  const configPath = getConfigPath();
  if (!configPath) throw new Error("Run slopsec setup from a workspace with slopsec.config.ts");
  const workspaceDir = path.dirname(configPath);
  setSetupDocumentationWorkspace(workspaceDir);
  const projectRoot = options.root
    ? path.resolve(options.root)
    : project
      ? path.resolve(workspaceDir, project.root)
      : undefined;
  if (!projectRoot) throw new Error(`Project ${projectId} is missing from slopsec.config.ts`);

  const focuses = resolveFocuses(projectId, options.focus);

  if (options.status) {
    const status = buildSetupStatus({ workspaceDir, projectId, focuses });
    console.log(JSON.stringify(status, null, outputMode === "jsonl" ? undefined : 2));
    return;
  }

  const routeWasProvided = Boolean(
    options.modelAuth ||
      options.aiProvider ||
      options.aiApiKeyEnv ||
      options.aiBaseUrl ||
      options.aiCredentialHeader,
  );
  const configuredRoute = getConfig()?.ai as ModelRoute | undefined;
  const route = routeWasProvided ? modelRouteFromCli(options) : configuredRoute;
  let agent = options.agent;
  let model = options.model;
  let thinkingLevel = options.thinkingLevel;
  const profile = parseModelProfile(options.modelProfile);
  if (
    headless &&
    !model &&
    !profile &&
    !options.yes &&
    !getConfig()?.defaultModel &&
    !readSetupState(projectId)?.agent.model
  ) {
    throw new SetupProtocolError({
      code: "MODEL_SELECTION_REQUIRED",
      message: "Choose --model-profile best, value, or budget before the first headless setup.",
      missingInputs: ["model.profile"],
      choices: [
        { value: "best", label: "Best benchmark score", recommended: true },
        { value: "value", label: "Best score within 2.5× relative benchmark cost" },
        { value: "budget", label: "Lowest-cost recommended combination" },
      ],
    });
  }
  if (!model && (profile || (headless && options.yes && !getConfig()?.defaultModel))) {
    const choice = profile
      ? await resolveModelProfile({ profile, route: route ?? DEFAULT_MODEL_ROUTE, agent })
      : await resolveLatestModel({ route: route ?? DEFAULT_MODEL_ROUTE, agent });
    agent = choice.agent;
    model = choice.model;
    thinkingLevel ??= choice.thinkingLevel;
  }
  const abortController = new AbortController();
  const releaseSetupLock = acquireSetupLock(workspaceDir);
  let reporter: Awaited<ReturnType<typeof createSetupReporter>> | undefined;
  let nextStep: SetupNextStep | undefined;
  let goals: GoalResult[] = [];
  try {
    reporter = await createSetupReporter({
      workspaceDir,
      projectId,
      noTui: options.tui === false,
      focuses: focuses.map(({ focus }) => focus),
      onCancel: () => abortController.abort(),
      outputMode,
    });
    const result = await runSetupWorkflow({
      workspaceDir,
      projectId,
      projectRoot,
      agent,
      model,
      thinkingLevel,
      modelRoute: route,
      packageManager: options.packageManager,
      skipInstall: options.skipInstall,
      nonInteractive: headless,
      teamId: options.vercelTeamId,
      vercelProjectId: options.vercelProjectId,
      allowProjectCreate: options.yes,
      vercelProjectName:
        options.vercelProjectName ?? deterministicVercelProjectName(projectId, projectRoot),
      concurrency: options.concurrency,
      through: options.through,
      focus: options.focus,
      limit: options.limit,
      maxCostUsd: options.maxCostUsd,
      maxDurationMs: options.maxDurationMs ?? options.maxDuration,
      signal: abortController.signal,
      reporter,
    });
    goals = result.goals;
    if (result.process && !headless && !options.yes) {
      // Setup is done, so the open results screen must not block another run.
      releaseSetupLock();
      nextStep = await reporter.chooseNextStep?.(result);
    }
    await reporter.close("success");
    printSetupSummary(result, {
      workspaceDir,
      projectId,
      logPath: reporter.logPath,
      outputMode,
      nextStep,
    });
  } catch (error) {
    await reporter?.close(abortController.signal.aborted ? "cancelled" : "error");
    if (reporter?.logPath && outputMode === "human") {
      console.error(`Full setup log: ${reporter.logPath}`);
    }
    throw error;
  } finally {
    releaseSetupLock();
  }
  runSetupNextStep(nextStep, { workspaceDir, projectId, goals });
}
