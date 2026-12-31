import path from "node:path";
import { findProject, getConfig, getConfigPath } from "@slopsec/core";
import { type ModelProfile, parseModelProfile } from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import { resolveFocuses } from "../focus.js";
import { resolveProjectId } from "../resolve-project-id.js";
import type { SupportedPackageManager } from "../setup/install.js";
import { shouldUseHeadlessMode } from "../setup/interaction.js";
import { type ModelRouteCliOptions, modelRouteFromCli } from "../setup/options.js";
import { deterministicVercelProjectName } from "../setup/project-name.js";
import {
  parseSetupOutputMode,
  type SetupOutputMode,
  setSetupDocumentationWorkspace,
} from "../setup/protocol.js";
import { runSetupSession, selectHeadlessModel } from "../setup/session.js";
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
  const needsModel =
    headless &&
    !getConfig()?.defaultModel &&
    (options.yes || !readSetupState(projectId)?.agent.model);
  if (!model && (profile || needsModel)) {
    const choice = await selectHeadlessModel({ profile, route, agent, yes: options.yes });
    agent = choice.agent;
    model = choice.model;
    thinkingLevel ??= choice.thinkingLevel;
  }
  await runSetupSession({
    focuses: focuses.map(({ focus }) => focus),
    outputMode,
    noTui: options.tui === false,
    askNextStep: !headless && !options.yes,
    workflow: {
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
      maxDurationMs: options.maxDuration,
    },
  });
}
