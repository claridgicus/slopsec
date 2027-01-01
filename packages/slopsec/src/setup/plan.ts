import fs from "node:fs";
import path from "node:path";
import { projectConfigPath, type SlopsecConfig } from "@slopsec/core";
import { resolveDefaultModel } from "../agent-defaults.js";
import { DEFAULT_MODEL_ROUTE } from "../auth/cliproxy.js";
import { resolveLatestModel } from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import { focusNames } from "../focus.js";
import { loadConfig } from "../load-config.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { type CostEstimate, estimateReviewCost } from "./cost-estimate.js";
import { listGoalFiles } from "./focus-prompt.js";
import { type SupportedPackageManager, selectPackageManager } from "./install.js";
import {
  hasCompletedAnalysis,
  persistedModelRoute,
  readWorkspaceState,
} from "./persisted-route.js";
import {
  type SetupDocumentation,
  setSetupDocumentationWorkspace,
  setupDocumentation,
} from "./protocol.js";
import { listRepositoryFiles } from "./repository-files.js";

export interface SetupPlan {
  type: "plan";
  ready: boolean;
  repository: { id: string; root: string; files: number };
  workspace: { path: string; exists: boolean; resumable: boolean };
  install: { required: boolean; packageManager: SupportedPackageManager };
  model?: {
    agent: string;
    model: string;
    thinkingLevel?: string;
  };
  /** What the run will look for: a name, a comma-separated list, or `all`. */
  focus?: string;
  /** What the review would use at API prices. */
  estimate?: CostEstimate;
  phases: string[];
  missingInputs: string[];
  suggestedArgs: string[];
  documentation?: SetupDocumentation;
}

/** The model a run uses when setup doesn't ask: the flags, then the last run, then the defaults. */
export async function resolveRunModel(options: {
  agent?: string;
  model?: string;
  thinkingLevel?: string;
  saved?: { type: string; model: string; thinkingLevel?: string };
  config?: SlopsecConfig;
  route: ModelRoute;
}): Promise<{ agent: string; model: string; thinkingLevel?: string }> {
  const { saved } = options;
  const agent = options.agent ?? saved?.type ?? options.config?.defaultAgent ?? "codex";
  const agentType = resolveAgentType(agent);
  return {
    agent,
    model:
      options.model ??
      (saved?.type === agentType
        ? saved.model
        : await resolveDefaultModel(agentType, options.route)),
    thinkingLevel: options.thinkingLevel ?? saved?.thinkingLevel,
  };
}

export async function buildSetupPlan(options: {
  workspaceDir: string;
  projectRoot: string;
  projectId: string;
  packageManager?: SupportedPackageManager;
  modelRoute?: ModelRoute;
  model?: string;
  agent?: string;
  thinkingLevel?: string;
  focus?: string;
  limit?: number;
  yes?: boolean;
}): Promise<SetupPlan> {
  const workspaceDir = path.resolve(options.workspaceDir);
  setSetupDocumentationWorkspace(workspaceDir);
  const projectRoot = path.resolve(options.projectRoot);
  const workspaceExists = fs.existsSync(workspaceDir);
  const installed = fs.existsSync(path.join(workspaceDir, "node_modules", "slopsec"));
  const resumable =
    fs.existsSync(path.join(workspaceDir, "slopsec.config.ts")) &&
    fs.existsSync(path.resolve(workspaceDir, projectConfigPath(options.projectId)));
  // A resumed run starts from what the workspace has saved.
  const config = resumable && installed ? (await loadConfig(workspaceDir))?.config : undefined;
  const saved = resumable ? readWorkspaceState(workspaceDir, options.projectId)?.agent : undefined;
  const route =
    options.modelRoute ??
    (resumable ? persistedModelRoute(workspaceDir, options.projectId) : undefined) ??
    config?.ai ??
    DEFAULT_MODEL_ROUTE;
  const missingInputs: string[] = [];
  const suggestedArgs: string[] = [];
  if (!options.focus) {
    missingInputs.push("focus");
    suggestedArgs.push("--focus", "<names>");
  }
  let model: SetupPlan["model"];
  const keepsModel = resumable && hasCompletedAnalysis(workspaceDir, options.projectId);
  if (options.model || keepsModel) {
    model = await resolveRunModel({ ...options, saved, config, route });
  } else if (options.yes) {
    const latest = await resolveLatestModel({ route, agent: options.agent });
    model = { ...latest, thinkingLevel: options.thinkingLevel ?? latest.thinkingLevel };
  } else {
    missingInputs.push("model");
    suggestedArgs.push("--yes");
  }

  const goals = options.focus ? focusNames(options.focus) : [];
  const estimate =
    model && goals.length > 0
      ? estimateReviewCost({
          projectId: options.projectId,
          workspaceDir,
          goals: await listGoalFiles(goals, { ...options, workspaceDir, projectRoot }),
          limit: options.limit,
          model: model.model,
          thinkingLevel: model.thinkingLevel,
        })
      : undefined;

  const repositoryFiles = listRepositoryFiles(projectRoot, workspaceDir);
  const documentation = setupDocumentation();
  return {
    type: "plan",
    ready: missingInputs.length === 0,
    repository: { id: options.projectId, root: projectRoot, files: repositoryFiles.length },
    workspace: {
      path: workspaceDir,
      exists: workspaceExists,
      resumable,
    },
    install: {
      required: !installed,
      packageManager: selectPackageManager(workspaceDir, options.packageManager),
    },
    model,
    focus: options.focus,
    ...(estimate ? { estimate } : {}),
    phases: ["workspace", "install", "model-access", "project-summary", "queue-files", "review"],
    missingInputs,
    suggestedArgs,
    ...(documentation ? { documentation } : {}),
  };
}
