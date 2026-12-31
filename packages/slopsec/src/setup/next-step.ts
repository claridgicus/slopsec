import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";
import { getFocus } from "@slopsec/processor";
import { BOLD, CYAN, DIM, RESET, YELLOW } from "../formatters.js";
import { acquireSetupLock } from "./lock.js";
import { relativeDisplayPath, shellPath } from "./reporter.js";

export type SetupNextStep = "revalidate" | "fix" | "exit";

interface SetupNextStepOption {
  step: SetupNextStep;
  label: string;
  detail: string;
}

export const setupNextSteps: SetupNextStepOption[] = [
  {
    step: "revalidate",
    label: "Revalidate the findings (recommended)",
    detail:
      "Findings come from one pass, so expect some that don't hold up. Revalidation re-reads the code behind each one and records a verdict. It costs about as much as the review.",
  },
  {
    step: "fix",
    label: "Fix them with your coding agent",
    detail:
      "Prints a prompt to paste into Claude Code, Cursor, Codex, or another coding agent. It tells the agent to export the findings, check each one against the code, and fix the real ones.",
  },
  {
    step: "exit",
    label: "Exit",
    detail: "Prints both steps as commands you can run later. The findings stay in the workspace.",
  },
];

/** A focus and the project id that holds its results. */
export interface ReviewedGoal {
  name: string;
  projectId: string;
}

export function buildFixPrompt(options: {
  goals: ReviewedGoal[];
  workspaceDir: string;
  findingsDir: string;
}): string[] {
  const out = shellPath(relativeDisplayPath(options.findingsDir, options.workspaceDir));
  return [
    `slopsec reviewed this repository for ${options.goals.length === 1 ? "one goal" : `${options.goals.length} goals`}:`,
    ...options.goals.map(({ name }) => `- ${getFocus(name).summary}`),
    "",
    "1. Write one Markdown file per open finding into",
    `   ${options.findingsDir}:`,
    "",
    `   (cd ${shellPath(options.workspaceDir)} && npx slopsec export --project-id ${options.goals.map((goal) => goal.projectId).join(",")} --format md-dir --out ${out})`,
    "",
    "2. Work through the files one severity directory at a time,",
    "   starting with HIGH. Read the code each finding points",
    "   to and decide whether the issue is real before you change",
    "   anything.",
    "3. Fix each real finding with the smallest change that resolves it.",
    "   Add a regression test where the surrounding code has tests.",
    "4. Keep the exported findings out of version control.",
    "",
    "When you finish, list what you fixed, what you judged a false",
    "positive and why, and what needs my decision.",
  ];
}

function runWorkspaceCommand(workspaceDir: string, args: string[]): number {
  const cli = path.join(workspaceDir, "node_modules", "slopsec", "dist", "cli.mjs");
  // The results screen gave up the setup lock, so another setup may have started since.
  const releaseSetupLock = acquireSetupLock(workspaceDir);
  try {
    const { status, signal } = spawnSync(process.execPath, [cli, ...args], {
      cwd: workspaceDir,
      stdio: "inherit",
    });
    return status ?? (signal ? 128 + constants.signals[signal] : 1);
  } finally {
    releaseSetupLock();
  }
}

export function runSetupNextStep(
  step: SetupNextStep | undefined,
  options: {
    workspaceDir: string;
    projectId: string;
    goals: ReviewedGoal[];
    runCommand?: (workspaceDir: string, args: string[]) => number;
  },
): void {
  if (step !== "revalidate" && step !== "fix") return;
  const { workspaceDir, projectId, goals } = options;
  const focus = goals.map(({ name }) => name).join(",");
  const cwd = process.cwd();

  if (step === "revalidate") {
    const workspace = relativeDisplayPath(workspaceDir, cwd);
    const command = `${workspace === "." ? "" : `cd ${shellPath(workspace)} && `}npx slopsec revalidate --project-id ${projectId} --focus ${focus}`;
    console.log(`\n${BOLD}Revalidating the findings${RESET}`);
    console.log(`${DIM}Same as: ${command}${RESET}\n`);
    const status = (options.runCommand ?? runWorkspaceCommand)(workspaceDir, [
      "revalidate",
      "--project-id",
      projectId,
      "--focus",
      focus,
    ]);
    if (status !== 0) {
      process.exitCode = status;
      console.log(
        `\n${YELLOW}Revalidation stopped before it finished.${RESET} Run it again to continue where it left off:`,
      );
      console.log(`  ${CYAN}${command}${RESET}`);
      return;
    }
  }

  console.log(
    `\n${BOLD}${step === "revalidate" ? "Next: fix" : "Fix"} the findings with your coding agent${RESET}`,
  );
  console.log(
    `${YELLOW}Paste this into your coding agent${RESET} ${DIM}(Claude Code, Cursor, Codex, OpenCode, Pi, etc.):${RESET}\n`,
  );
  const findingsDir = path.resolve(cwd, "findings");
  for (const line of buildFixPrompt({
    workspaceDir,
    findingsDir,
    goals,
  })) {
    console.log(`    ${CYAN}${line}${RESET}`);
  }
}
