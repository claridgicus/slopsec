import { DEFAULT_MODEL_ROUTE } from "../auth/cliproxy.js";
import { type InteractiveModelSelection, resolveLatestModel } from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import { type GoalResult, runSetupWorkflow, type SetupWorkflowOptions } from "./coordinator.js";
import { acquireSetupLock } from "./lock.js";
import { runSetupNextStep, type SetupNextStep } from "./next-step.js";
import { type SetupOutputMode, SetupProtocolError } from "./protocol.js";
import { createSetupReporter, printSetupSummary, type SetupReporter } from "./reporter.js";

/** Pick the newest model for a run nobody can be asked about, if `yes` allows it. */
export async function selectHeadlessModel(options: {
  route?: ModelRoute;
  agent?: string;
  yes?: boolean;
}): Promise<InteractiveModelSelection> {
  const { agent, route = DEFAULT_MODEL_ROUTE } = options;
  if (options.yes) return await resolveLatestModel({ route, agent });
  throw new SetupProtocolError({
    code: "MODEL_SELECTION_REQUIRED",
    message: "Pass --model <model> for the first headless setup, or --yes to use the newest model.",
    missingInputs: ["model"],
    actions: [
      {
        id: "accept-defaults",
        description: "Use the newest model.",
        resumeArgs: ["--yes"],
      },
    ],
  });
}

/** Run setup under the workspace lock, report its progress, and follow up on the results. */
export async function runSetupSession(options: {
  workflow: Omit<SetupWorkflowOptions, "reporter" | "signal"> & { workspaceDir: string };
  focuses: string[];
  outputMode: SetupOutputMode;
  noTui?: boolean;
  /** Ask what to do with the results. */
  askNextStep: boolean;
  onStart?: (reporter: SetupReporter) => void;
}): Promise<void> {
  const { workflow, outputMode } = options;
  const { workspaceDir, projectId } = workflow;
  const releaseSetupLock = acquireSetupLock(workspaceDir);
  const abortController = new AbortController();
  let reporter: SetupReporter | undefined;
  let nextStep: SetupNextStep | undefined;
  let goals: GoalResult[] = [];
  try {
    reporter = await createSetupReporter({
      workspaceDir,
      projectId,
      noTui: options.noTui,
      focuses: options.focuses,
      outputMode,
      onCancel: () => abortController.abort(),
    });
    options.onStart?.(reporter);
    const result = await runSetupWorkflow({
      ...workflow,
      signal: abortController.signal,
      reporter,
    });
    goals = result.goals;
    if (result.process && options.askNextStep) {
      // Setup is done, so the open results screen must not block another run.
      releaseSetupLock();
      nextStep = await reporter.chooseNextStep?.(result);
    }
    await reporter.close();
    printSetupSummary(result, {
      workspaceDir,
      projectId,
      logPath: reporter.logPath,
      outputMode,
      nextStep,
    });
  } catch (error) {
    await reporter?.close();
    if (reporter?.logPath && outputMode === "human") {
      console.error(`Full setup log: ${reporter.logPath}`);
    }
    throw error;
  } finally {
    releaseSetupLock();
  }
  runSetupNextStep(nextStep, { workspaceDir, projectId, goals });
}
