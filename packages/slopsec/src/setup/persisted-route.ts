import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@slopsec/core";
import type { ModelRoute } from "../auth/model-route.js";
import { readSetupState, type SetupState } from "./state.js";
import { readWorkspaceConfigRoute } from "./workspace-config.js";

/**
 * Route a resumed run must reuse. The login checkpoint is authoritative once
 * setup got that far; before it, the only record is the route line the first
 * run wrote into the generated config. A resume with neither uses the default
 * route.
 */
export function persistedModelRoute(
  workspaceDir: string,
  projectId: string,
): ModelRoute | undefined {
  return checkpointRoute(workspaceDir, projectId) ?? readWorkspaceConfigRoute(workspaceDir);
}

/** Whether setup has finished a step that runs a model, for any focus. */
export function hasCompletedAnalysis(workspaceDir: string, projectId: string): boolean {
  return Boolean(
    inWorkspace(workspaceDir, () => {
      const data = path.dirname(path.resolve(dataDir(projectId)));
      return fs
        .readdirSync(data)
        .filter((id) => id === projectId || id.startsWith(`${projectId}--`))
        .some((id) => readSetupState(id)?.phases.info?.status === "complete");
    }),
  );
}

function checkpointRoute(workspaceDir: string, projectId: string): ModelRoute | undefined {
  const state = readWorkspaceState(workspaceDir, projectId);
  return (state?.connection as { route?: ModelRoute } | undefined)?.route;
}

/** Setup state paths resolve against the data root, which is relative to cwd. */
export function readWorkspaceState(
  workspaceDir: string,
  projectId: string,
): SetupState | undefined {
  return inWorkspace(workspaceDir, () => readSetupState(projectId));
}

function inWorkspace<T>(workspaceDir: string, read: () => T): T | undefined {
  const originalCwd = process.cwd();
  try {
    process.chdir(workspaceDir);
    return read();
  } catch {
    return undefined;
  } finally {
    process.chdir(originalCwd);
  }
}
