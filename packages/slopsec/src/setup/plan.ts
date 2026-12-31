import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectConfigPath } from "@slopsec/core";
import { resolveDefaultModel } from "../agent-defaults.js";
import { DEFAULT_MODEL_ROUTE } from "../auth/cliproxy.js";
import type { ModelProfile } from "../auth/model-picker.js";
import { resolveLatestModel, resolveModelProfile } from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import {
  type RunVercelCli,
  readWorkspaceLink,
  runPinnedVercelCli,
  vercelAuthRecoveryActions,
} from "../auth/vercel-link.js";
import { loadEnvFile } from "../env-file.js";
import { loadConfig } from "../load-config.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { type SupportedPackageManager, selectPackageManager } from "./install.js";
import {
  hasCompletedAnalysis,
  persistedModelRoute,
  readWorkspaceState,
} from "./persisted-route.js";
import {
  type SetupAction,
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
  vercel: {
    action: "not-required" | "reuse-link" | "use-token-triple" | "discover-cli";
    link?: { teamId: string; projectId: string };
    credentialSources: string[];
    deterministicProjectName: string;
  };
  model?: {
    profile?: ModelProfile;
    agent: string;
    model: string;
    thinkingLevel?: string;
    score?: number;
    relativePrice?: number;
    benchmarkData?: "live" | "cached";
  };
  /** What the run will look for: a name, a comma-separated list, or `all`. */
  focus?: string;
  phases: string[];
  missingInputs: string[];
  suggestedArgs: string[];
  actions: SetupAction[];
  documentation?: SetupDocumentation;
}

export async function buildSetupPlan(options: {
  workspaceDir: string;
  projectRoot: string;
  projectId: string;
  packageManager?: SupportedPackageManager;
  modelRoute?: ModelRoute;
  modelProfile?: ModelProfile;
  model?: string;
  agent?: string;
  thinkingLevel?: string;
  focus?: string;
  yes?: boolean;
  teamId?: string;
  vercelProjectId?: string;
  deterministicProjectName: string;
  env?: NodeJS.ProcessEnv;
  runCli?: RunVercelCli;
}): Promise<SetupPlan> {
  const workspaceDir = path.resolve(options.workspaceDir);
  setSetupDocumentationWorkspace(workspaceDir);
  const projectRoot = path.resolve(options.projectRoot);
  const env = { ...(options.env ?? process.env) };
  await loadEnvFile(path.join(workspaceDir, ".env.local"), env);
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
    (config?.ai as ModelRoute | undefined) ??
    DEFAULT_MODEL_ROUTE;
  const needsVercel = route.mode !== "proxy" && route.mode !== "local";
  const link = await readWorkspaceLink(workspaceDir);
  const tokenTriple = Boolean(
    env.VERCEL_TOKEN &&
      (options.teamId ?? env.VERCEL_TEAM_ID) &&
      (options.vercelProjectId ?? env.VERCEL_PROJECT_ID),
  );
  const linkCredential = Boolean(link && (env.VERCEL_OIDC_TOKEN || env.VERCEL_TOKEN));
  let cliAuthenticated = false;
  if (needsVercel && !linkCredential && !tokenTriple) {
    // `npx` fails in a target repo whose `devEngines.packageManager` is not npm.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-vercel-"));
    try {
      cliAuthenticated =
        (await (options.runCli ?? runPinnedVercelCli)(["whoami"], cwd)).exitCode === 0;
    } catch {
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
  const missingInputs: string[] = [];
  const suggestedArgs: string[] = [];
  if (!options.focus) {
    missingInputs.push("focus");
    suggestedArgs.push("--focus", "<names>");
  }
  const actions: SetupAction[] = [];
  if (!needsVercel) {
    // Neither route links a Vercel project.
  } else if (!linkCredential && !tokenTriple && !cliAuthenticated) {
    missingInputs.push("vercel.authentication");
    actions.push(...vercelAuthRecoveryActions(workspaceDir, link !== null));
  } else if (!link && !tokenTriple && !options.vercelProjectId && !options.yes) {
    missingInputs.push("vercel.projectCreationApproval");
    suggestedArgs.push("--yes");
  }

  let model: SetupPlan["model"];
  const keepsModel = resumable && hasCompletedAnalysis(workspaceDir, options.projectId);
  if (options.model || keepsModel) {
    const agent = options.agent ?? saved?.type ?? config?.defaultAgent ?? "codex";
    const agentType = resolveAgentType(agent);
    model = {
      agent,
      model:
        options.model ??
        (saved?.type === agentType ? saved.model : await resolveDefaultModel(agentType, route)),
      thinkingLevel: options.thinkingLevel ?? saved?.thinkingLevel,
    };
  } else if (options.modelProfile || options.yes) {
    if (options.modelProfile) {
      const profile = options.modelProfile;
      const selected = await resolveModelProfile({ profile, route, agent: options.agent });
      model = {
        profile,
        agent: selected.agent,
        model: selected.model,
        thinkingLevel: options.thinkingLevel ?? selected.thinkingLevel,
        score: selected.score,
        relativePrice: selected.relativePrice,
        benchmarkData: selected.live ? "live" : "cached",
      };
    } else {
      const {
        agent,
        model: name,
        thinkingLevel,
      } = await resolveLatestModel({
        route,
        agent: options.agent,
      });
      model = { agent, model: name, thinkingLevel: options.thinkingLevel ?? thinkingLevel };
    }
  } else {
    missingInputs.push("model.profile");
    suggestedArgs.push("--model-profile", "best");
  }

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
    vercel: {
      action: !needsVercel
        ? "not-required"
        : linkCredential
          ? "reuse-link"
          : tokenTriple
            ? "use-token-triple"
            : "discover-cli",
      ...(link ? { link: { teamId: link.orgId, projectId: link.projectId } } : {}),
      credentialSources: needsVercel
        ? [
            ...(env.VERCEL_OIDC_TOKEN ? ["oidc"] : []),
            ...(env.VERCEL_TOKEN ? ["access-token"] : []),
            ...(cliAuthenticated ? ["vercel-cli-authenticated"] : ["vercel-cli"]),
          ]
        : [],
      deterministicProjectName: options.deterministicProjectName,
    },
    model,
    focus: options.focus,
    phases: [
      "workspace",
      "install",
      "vercel-and-model-access",
      "project-summary",
      "queue-files",
      "review",
    ],
    missingInputs,
    suggestedArgs,
    actions,
    ...(documentation ? { documentation } : {}),
  };
}
