import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@slopsec/core";
import type { ResolvedFocus } from "../focus.js";
import { readSetupState, type SetupPhase, type SetupState } from "./state.js";

const WORKSPACE_PHASES: SetupPhase[] = ["scaffold", "install", "login"];
const FOCUS_PHASES: SetupPhase[] = ["info", "queue", "process"];

/** Checkpoint status for the workspace and for each focus. */
export function buildSetupStatus(options: {
  workspaceDir: string;
  projectId: string;
  focuses: ResolvedFocus[];
}): Record<string, unknown> {
  const state = readSetupState(options.projectId);
  const installed = fs.existsSync(path.join(options.workspaceDir, "node_modules", "slopsec"));
  return {
    type: "status",
    projectId: options.projectId,
    workspace: options.workspaceDir,
    resumable: Boolean(state),
    currentPhase: state?.currentPhase,
    model: state?.agent,
    phases: WORKSPACE_PHASES.map((phase) =>
      describePhase(state, phase, phase === "install" && !installed && "slopsec is not installed"),
    ),
    goals: options.focuses.map(({ focus, projectId }) => {
      const own = readSetupState(projectId);
      const hasInfo = fs.existsSync(path.join(path.resolve(dataDir(projectId)), "INFO.md"));
      return {
        focus,
        projectId,
        phases: FOCUS_PHASES.map((phase) =>
          describePhase(own, phase, phase === "info" && !hasInfo && "INFO.md is missing"),
        ),
        lastError: own?.lastError,
        updatedAt: own?.updatedAt,
      };
    }),
    lastError: state?.lastError,
    updatedAt: state?.updatedAt,
  };
}

function describePhase(
  state: SetupState | undefined,
  phase: SetupPhase,
  missingOutput: string | false,
): Record<string, unknown> {
  const checkpoint = state?.phases[phase];
  const stale = checkpoint?.status === "complete" && missingOutput;
  let reason = "not completed yet";
  if (stale) reason = stale;
  else if (checkpoint?.status === "complete") {
    reason = "checkpoint complete; inputs and outputs are checked again on resume";
  } else if (checkpoint?.status === "error") {
    reason =
      state?.lastError?.phase === phase ? state.lastError.message : "previous attempt failed";
  }
  return {
    phase,
    status: stale ? "stale" : (checkpoint?.status ?? "pending"),
    reason,
    startedAt: checkpoint?.startedAt,
    completedAt: checkpoint?.completedAt,
  };
}
