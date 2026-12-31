import fs from "node:fs";
import path from "node:path";
import { dataDir, type Severity } from "@slopsec/core";
import { BOLD, CYAN, DIM, GREEN, RESET, severityColor, YELLOW } from "../formatters.js";
import type { GoalResult, ReviewTotals, SetupWorkflowResult } from "./coordinator.js";
import type { SetupNextStep } from "./next-step.js";
import { normalizeTerminalLine } from "./output.js";
import type { SetupOutputMode } from "./protocol.js";
import type { SetupPhase } from "./state.js";

export type SetupEvent =
  | { type: "phase-start"; phase: SetupPhase; label: string }
  | { type: "phase-skip"; phase: SetupPhase; reason: string }
  | { type: "phase-complete"; phase: SetupPhase; durationMs: number }
  | { type: "phase-error"; phase: SetupPhase; message: string }
  | {
      type: "log";
      phase?: SetupPhase;
      level: "debug" | "info" | "warn";
      message: string;
    }
  | {
      type: "progress";
      phase: SetupPhase;
      current?: number;
      total?: number;
      message?: string;
    }
  | {
      type: "metrics";
      phase: SetupPhase;
      values: Record<string, number | string>;
    };

export interface RecordedSetupEvent {
  sequence: number;
  timestamp: string;
  event: SetupEvent;
}

export interface SetupReporter {
  readonly interactive: boolean;
  readonly logPath?: string;
  emit(event: SetupEvent): void;
  suspend<T>(work: () => Promise<T>): Promise<T>;
  chooseNextStep?(result: SetupWorkflowResult): Promise<SetupNextStep>;
  close(result: "success" | "error" | "cancelled"): Promise<void>;
}

export interface CreateSetupReporterOptions {
  /** What the run looks for. */
  focuses: string[];
  workspaceDir: string;
  projectId: string;
  noTui?: boolean;
  env?: NodeJS.ProcessEnv;
  onCancel?: () => void;
  outputMode?: SetupOutputMode;
}

const TOKEN_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\b(?:vck|vercel|sk|sess)-[A-Za-z0-9._-]{12,}\b/gi,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /([a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:)[^\s/@]+@/gi,
];

export function createSetupRedactor(
  env: NodeJS.ProcessEnv = process.env,
): (value: string) => string {
  const secrets = Object.entries(env)
    .filter(
      ([name, value]) =>
        Boolean(value) &&
        /(TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|CREDENTIAL)/i.test(name) &&
        value!.length >= 8,
    )
    .map(([, value]) => value!)
    .sort((left, right) => right.length - left.length);
  return (input) => {
    let output = input;
    for (const secret of secrets) output = output.replaceAll(secret, "[REDACTED]");
    for (const pattern of TOKEN_PATTERNS) {
      output = output.replace(pattern, (_match, capture) =>
        typeof capture === "string" ? `${capture}[REDACTED]@` : "[REDACTED]",
      );
    }
    return output;
  };
}

export function sanitizeSetupEvent(
  event: SetupEvent,
  redact: (value: string) => string,
): SetupEvent {
  if (event.type === "log")
    return { ...event, message: redact(normalizeTerminalLine(event.message)) };
  if (event.type === "phase-error")
    return { ...event, message: redact(normalizeTerminalLine(event.message)) };
  if (event.type === "phase-skip")
    return { ...event, reason: redact(normalizeTerminalLine(event.reason)) };
  if (event.type === "progress" && event.message) {
    return { ...event, message: redact(normalizeTerminalLine(event.message)) };
  }
  return event;
}

export abstract class PersistentSetupReporter implements SetupReporter {
  abstract readonly interactive: boolean;
  readonly logPath: string;
  private sequence = 0;
  private readonly redact: (value: string) => string;
  protected readonly focuses: string[];

  constructor(options: CreateSetupReporterOptions) {
    this.focuses = options.focuses;
    const setupDir = path.resolve(options.workspaceDir, dataDir(options.projectId), "setup");
    fs.mkdirSync(setupDir, { recursive: true });
    const stamp = new Date()
      .toISOString()
      .replace(/[-:.TZ]/g, "")
      .slice(0, 14);
    this.logPath = path.join(setupDir, `setup-${stamp}-${process.pid}.jsonl`);
    fs.writeFileSync(this.logPath, "", { mode: 0o600 });
    this.redact = createSetupRedactor(options.env);
  }

  emit(event: SetupEvent): void {
    const safe = sanitizeSetupEvent(event, this.redact);
    const recorded: RecordedSetupEvent = {
      sequence: ++this.sequence,
      timestamp: new Date().toISOString(),
      event: safe,
    };
    fs.appendFileSync(this.logPath, `${JSON.stringify(recorded)}\n`);
    this.renderEvent(safe);
  }

  protected abstract renderEvent(event: SetupEvent): void;

  async suspend<T>(work: () => Promise<T>): Promise<T> {
    return await work();
  }

  async close(_result: "success" | "error" | "cancelled"): Promise<void> {}
}

class LineSetupReporter extends PersistentSetupReporter {
  readonly interactive = false;

  protected renderEvent(event: SetupEvent): void {
    switch (event.type) {
      case "phase-start":
        console.log(`→ ${event.label}`);
        break;
      case "phase-skip":
        console.log(`✓ ${event.reason}`);
        break;
      case "phase-complete":
        console.log(
          `✓ ${phaseLabel(event.phase, this.focuses)} (${formatDuration(event.durationMs)})`,
        );
        break;
      case "phase-error":
        console.error(`✗ ${phaseLabel(event.phase, this.focuses)}: ${event.message}`);
        break;
      case "log":
        if (event.level === "warn") console.warn(event.message);
        break;
      case "progress":
      case "metrics":
        break;
    }
  }
}

class MachineSetupReporter extends PersistentSetupReporter {
  readonly interactive = false;
  private readonly outputMode: "json" | "jsonl";

  constructor(options: CreateSetupReporterOptions & { outputMode: "json" | "jsonl" }) {
    super(options);
    this.outputMode = options.outputMode;
  }

  protected renderEvent(event: SetupEvent): void {
    if (this.outputMode === "jsonl") {
      console.log(JSON.stringify({ type: "setup_event", event }));
    }
  }
}

/** Short name for what a run looks for. */
export function goalTitle(focuses: string[]): string {
  return focuses.length > 2 ? `${focuses.length} goals` : focuses.join(" + ");
}

export function phaseLabel(phase: SetupPhase, focuses: string[] = []): string {
  return {
    scaffold: "Workspace",
    install: "Install",
    login: "Model access",
    info: "Project summary",
    queue: "Queue files",
    process: focuses.length > 0 ? `Review: ${goalTitle(focuses)}` : "Review",
  }[phase];
}

export function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${durationMs}ms`;
  const seconds = Math.round(durationMs / 1_000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function visibleLength(value: string): number {
  return value.replace(/\x1b\[[0-9;]*m/g, "").length;
}

function summaryRow(columns: string[], widths: number[], rightAligned: number[] = []): string {
  return `│ ${columns
    .map((column, index) => {
      const padding = " ".repeat(Math.max(0, widths[index] - visibleLength(column)));
      return rightAligned.includes(index) ? `${padding}${column}` : `${column}${padding}`;
    })
    .join(" │ ")} │`;
}

export function relativeDisplayPath(file: string, cwd: string): string {
  return (path.relative(cwd, file) || ".").split(path.sep).join("/");
}

export function shellPath(file: string): string {
  if (/^[A-Za-z0-9_./-]+$/.test(file)) return file;
  return `'${file.replaceAll("'", `'\\''`)}'`;
}

function coloredSeverityCount(severity: Severity, count: number): string {
  if (count === 0) return `${DIM}0${RESET}`;
  return `${BOLD}${severityColor(severity)}${count}${RESET}`;
}

export function printSetupSummary(
  result: SetupWorkflowResult,
  options: {
    workspaceDir: string;
    projectId: string;
    logPath?: string;
    outputMode?: SetupOutputMode;
    nextStep?: SetupNextStep;
  },
): void {
  const cwd = process.cwd();
  const { projectId } = options;
  const { goals, process: totals } = result;
  const workspacePath = relativeDisplayPath(options.workspaceDir, cwd);
  const goToWorkspace = workspacePath === "." ? [] : [`cd ${shellPath(workspacePath)}`];
  const logPath = options.logPath && relativeDisplayPath(options.logPath, cwd);
  const infoPath = (goal: GoalResult) =>
    relativeDisplayPath(
      path.resolve(options.workspaceDir, dataDir(goal.projectId), "INFO.md"),
      cwd,
    );
  const printJson = (payload: Record<string, unknown>) =>
    console.log(
      JSON.stringify(options.outputMode === "jsonl" ? payload : { ...payload, type: undefined }),
    );
  const machine = options.outputMode && options.outputMode !== "human";
  const shared = {
    projectId,
    workspace: workspacePath,
    model: result.state.agent,
    goals: goals.map((goal) => ({ ...goal, projectSummary: infoPath(goal) })),
    detailedLog: logPath,
  };

  if (!totals) {
    const next = [...goToWorkspace, "npx slopsec setup"];
    if (machine) {
      printJson({
        type: "stopped",
        completed: false,
        stoppedAfter: result.stoppedAfter,
        ...shared,
        next,
      });
      return;
    }
    console.log(
      `\n${GREEN}✓${RESET} Slopsec setup stopped after ${BOLD}${result.stoppedAfter}${RESET}`,
    );
    console.log(`${DIM}Resume from the next checkpoint with:${RESET}`);
    for (const command of next) console.log(`  ${CYAN}${command}${RESET}`);
    return;
  }

  const findingsPath = relativeDisplayPath(path.resolve(cwd, "findings"), options.workspaceDir);
  const revalidate = `npx slopsec revalidate --project-id ${projectId} --focus ${goals.map((goal) => goal.name).join(",")}`;
  const exportFindings = `npx slopsec export --project-id ${goals.map((goal) => goal.projectId).join(",")} --only-true-positive --format md-dir --out ${shellPath(findingsPath)}`;
  if (machine) {
    printJson({
      type: "complete",
      ...shared,
      process: totals,
      next: [...goToWorkspace, revalidate, exportFindings],
    });
    return;
  }

  const findingLabel = totals.findingCount === 1 ? "finding" : "findings";
  console.log(
    `\n${GREEN}✓${RESET} Slopsec found ${BOLD}${YELLOW}${totals.findingCount} potential ${findingLabel}${RESET}`,
  );
  printFindingsTable(goals, totals);
  for (const goal of goals) {
    if (goal.remainingFiles === 0) continue;
    console.log(
      `${YELLOW}${goal.name}: ${goal.remainingFiles} files left to review.${RESET} Run slopsec init again to continue.`,
    );
  }
  const { model, thinkingLevel } = result.state.agent;
  const cost = totals.costUsd > 0 ? `$${totals.costUsd.toFixed(4)}` : undefined;
  console.log(
    `${DIM}Analysis: ${[model, thinkingLevel, cost].filter(Boolean).join(" · ")}${RESET}`,
  );

  if (options.nextStep !== "revalidate" && options.nextStep !== "fix") {
    console.log(`\n${BOLD}Next: revalidate the findings${RESET}`);
    console.log(`${DIM}Findings come from one pass, so expect some that don't hold up.${RESET}`);
    console.log(
      `${DIM}Revalidation re-reads the code behind each one and records a verdict.${RESET}`,
    );
    for (const command of [...goToWorkspace, revalidate])
      console.log(`  ${CYAN}${command}${RESET}`);

    console.log(`\n${BOLD}Export the confirmed findings${RESET}`);
    console.log(`  ${CYAN}${exportFindings}${RESET}`);
    console.log(`  ${GREEN}→ ${BOLD}findings/${RESET}`);
  }

  console.log(`\n${BOLD}Setup files${RESET}`);
  for (const goal of goals) console.log(`  Summary       ${infoPath(goal)}`);
  if (logPath) console.log(`  Detailed log  ${logPath}`);
}

function printFindingsTable(goals: GoalResult[], totals: ReviewTotals): void {
  const names = [...goals.map((goal) => goal.name), "Total"];
  const widths = [Math.max(...names.map((name) => name.length)), 5, 5, 5, 5, 5];
  const rightAligned = [1, 2, 3, 4, 5];
  const border = (left: string, separator: string, right: string) =>
    `${left}${widths.map((width) => "─".repeat(width + 2)).join(separator)}${right}`;
  const cells = (name: string, part: ReviewTotals) => [
    name,
    String(part.analysisCount),
    ...(["HIGH", "MEDIUM", "LOW"] as const).map((severity) =>
      coloredSeverityCount(severity, part.findingsBySeverity[severity] ?? 0),
    ),
    `${BOLD}${YELLOW}${part.findingCount}${RESET}`,
  ];
  console.log(border("┌", "┬", "┐"));
  console.log(
    summaryRow(
      ["Goal", "Files", "HIGH", "MED", "LOW", "TOTAL"].map((title) => `${BOLD}${title}${RESET}`),
      widths,
    ),
  );
  console.log(border("├", "┼", "┤"));
  for (const goal of goals) {
    if (goal.process) {
      console.log(summaryRow(cells(goal.name, goal.process), widths, rightAligned));
    }
  }
  if (goals.length > 1) {
    console.log(border("├", "┼", "┤"));
    console.log(summaryRow(cells("Total", totals), widths, rightAligned));
  }
  console.log(border("└", "┴", "┘"));
}

export async function createSetupReporter(
  options: CreateSetupReporterOptions,
): Promise<SetupReporter> {
  if (options.outputMode === "json" || options.outputMode === "jsonl") {
    return new MachineSetupReporter({ ...options, outputMode: options.outputMode });
  }
  const interactive =
    !options.noTui &&
    process.stdin.isTTY === true &&
    process.stdout.isTTY === true &&
    process.env.TERM !== "dumb" &&
    !process.env.CI;
  if (!interactive) return new LineSetupReporter(options);
  try {
    const { InkSetupReporter } = await import("./tui.js");
    return new InkSetupReporter(options);
  } catch (error) {
    console.warn(
      `[slopsec] interactive dashboard unavailable; using line output: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new LineSetupReporter(options);
  }
}
