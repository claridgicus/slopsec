import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAllFileRecords, setLoadedConfig, writeFileRecord } from "@slopsec/core";
import { getFocus, type RunPool } from "@slopsec/processor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSetupWorkflow, type SetupWorkflowOptions } from "../setup/coordinator.js";
import { parseFocusAnswer } from "../setup/focus-prompt.js";
import { hasCompletedAnalysis } from "../setup/persisted-route.js";
import { buildFocusSummaryPrompt, parseFocusSummary } from "../setup/project-summary.js";
import { phaseLabel, type SetupReporter } from "../setup/reporter.js";
import {
  persistWorkspaceConfigFocus,
  readWorkspaceConfigFocus,
} from "../setup/workspace-config.js";

const silentReporter: SetupReporter = {
  interactive: false,
  emit() {},
  suspend: (work) => work(),
  async close() {},
};

const SUMMARY = `# app

## What this codebase does
A server.

## How it is built, tested, and run
\`\`\`
npm test
\`\`\`

## Where to look
server.ts

## Intentional choices
None found.`;

let root: string;
let workspaceDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-focus-"));
  workspaceDir = path.join(root, ".slopsec");
  fs.mkdirSync(path.join(workspaceDir, "data", "app"), { recursive: true });
  fs.writeFileSync(path.join(root, "server.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "util.ts"), "export const b = 2;\n");
  fs.writeFileSync(path.join(root, "notes.txt"), "not source\n");
  fs.writeFileSync(path.join(workspaceDir, "package.json"), "{}");
  // Self-contained, because "slopsec/config" doesn't resolve from a temporary directory.
  fs.writeFileSync(
    path.join(workspaceDir, "slopsec.config.ts"),
    'const defineConfig = (c: object) => c;\nexport default defineConfig({\n  projects: [{ id: "app", root: ".." }],\n});\n',
  );
});

afterEach(() => {
  setLoadedConfig({ projects: [] });
  fs.rmSync(root, { recursive: true, force: true });
});

function setup(overrides: Partial<SetupWorkflowOptions> = {}) {
  const summarize = vi.fn(async (_options: { focus: string }) => SUMMARY);
  const process = vi.fn(async (params: ProcessParams) => review(params));
  const run = () =>
    runSetupWorkflow({
      workspaceDir,
      projectId: "app",
      projectRoot: root,
      agent: "claude",
      model: "m",
      modelRoute: { mode: "local", provider: "local" },
      focus: "slop",
      reporter: silentReporter,
      ...overrides,
      services: {
        install: async () => ({ packageManager: "npm" }) as never,
        connect: async () => ({}),
        summarize,
        process: process as never,
      },
    });
  return { run, summarize, process };
}

type ProcessParams = { projectId: string; limit?: number; pool: RunPool };

/** Stands in for the agent: one HIGH finding in each reviewed file. */
function review({ projectId, limit }: ProcessParams) {
  const runId = `run-${projectId}`;
  const files = loadAllFileRecords(projectId).filter((record) => record.status === "pending");
  for (const record of files.slice(0, limit)) {
    writeFileRecord({
      ...record,
      status: "analyzed",
      findings: [
        {
          severity: "HIGH",
          category: "dead-code",
          title: record.filePath,
          description: "d",
          lineNumbers: [1],
          recommendation: "r",
          confidence: "high",
          producedByRunId: runId,
        },
      ],
      analysisHistory: [
        {
          runId,
          investigatedAt: new Date().toISOString(),
          durationMs: 1,
          agentType: "stub",
          model: "m",
          modelConfig: {},
          findingCount: 1,
          costUsd: 0.5,
        },
      ],
    });
  }
  return { runId, analysisCount: files.length, findingCount: files.length, errorBatchCount: 0 };
}

describe("setup with a focus", () => {
  it("summarizes, queues, and reviews, then continues with the rest", async () => {
    const { run, summarize, process } = setup({ limit: 1 });
    const result = await run();
    expect(result).toMatchObject({
      stoppedAfter: "process",
      goals: [{ name: "slop", projectId: "app--slop", remainingFiles: 1 }],
      process: { findingCount: 1, findingsBySeverity: { HIGH: 1 } },
    });
    expect(process.mock.calls[0]?.[0]).toMatchObject({ projectId: "app--slop", limit: 1 });
    const data = path.join(workspaceDir, "data", "app--slop");
    expect(fs.readFileSync(path.join(data, "INFO.md"), "utf8")).toContain("## Where to look");
    expect(fs.readdirSync(path.join(data, "files")).sort()).toHaveLength(2);
    expect(hasCompletedAnalysis(workspaceDir, "app")).toBe(true);

    await expect(run()).resolves.toMatchObject({ goals: [{ remainingFiles: 0 }] });
    await run();
    expect(summarize).toHaveBeenCalledOnce();
    expect(process).toHaveBeenCalledTimes(2);
  });

  it("uses the saved goal when none is passed", async () => {
    persistWorkspaceConfigFocus(workspaceDir, "slop");
    const { run } = setup({ focus: undefined, through: "summary" });
    await expect(run()).resolves.toMatchObject({ goals: [{ name: "slop" }] });
  });

  it("stops before paying for a summary when no file matches", async () => {
    const { run, summarize } = setup({ focus: "backlog" });
    await expect(run()).rejects.toThrow(/No files match "backlog".*\.backlog/);
    expect(summarize).not.toHaveBeenCalled();
  });
});

describe("setup with several goals", () => {
  it("reviews them at the same time with one pool and adds up the results", async () => {
    const { run, process } = setup({ focus: "slop,cost-and-perf", concurrency: 3, maxCostUsd: 9 });
    const running = new Set<string>();
    let together = 0;
    process.mockImplementation(async (params) => {
      running.add(params.projectId);
      await new Promise((resolve) => setTimeout(resolve, 20));
      together = Math.max(together, running.size);
      running.delete(params.projectId);
      return review(params);
    });

    const result = await run();
    expect(together).toBe(2);
    const pools = process.mock.calls.map(([params]) => params.pool);
    expect(pools[0]).toBe(pools[1]);
    expect(pools[0]).toMatchObject({ concurrency: 3, maxCostUsd: 9 });
    expect(result.goals.map(({ name, process }) => [name, process?.findingCount])).toEqual([
      ["slop", 2],
      ["cost-and-perf", 2],
    ]);
    expect(result.process).toMatchObject({ findingCount: 4, analysisCount: 4, costUsd: 2 });
  });

  it("skips goals with no files, and an added goal doesn't repeat finished ones", async () => {
    await setup({ focus: "slop" }).run();
    const { run, summarize, process } = setup({ focus: "slop,cost-and-perf,backlog" });
    const result = await run();
    expect(result.goals.map(({ name }) => name)).toEqual(["slop", "cost-and-perf"]);
    expect(summarize.mock.calls.map(([options]) => options.focus)).toEqual(["cost-and-perf"]);
    expect(process.mock.calls.map(([params]) => params.projectId)).toEqual(["app--cost-and-perf"]);
    expect(result.process?.findingCount).toBe(4);
  });

  it("finishes the other goals when one fails, then reports the failure", async () => {
    const { run, summarize, process } = setup({ focus: "slop,cost-and-perf" });
    summarize.mockImplementation(async ({ focus }) => {
      if (focus === "slop") throw new Error("no summary");
      return SUMMARY;
    });
    await expect(run()).rejects.toThrow("no summary");
    expect(process.mock.calls.map(([params]) => params.projectId)).toEqual(["app--cost-and-perf"]);
  });

  it("reports a shared cost limit once", async () => {
    const { run, process } = setup({ focus: "slop,cost-and-perf" });
    process.mockImplementation(async (params) => ({
      ...review(params),
      costLimitReached: { limitUsd: 1, actualUsd: 2 },
    }));
    await expect(run()).rejects.toMatchObject({ code: "COST_LIMIT_REACHED", kind: "limit" });
  });
});

describe("focus prompt answers", () => {
  const names = ["slop", "ci-speed", "backlog"];

  it.each([
    ["1", "slop"],
    ["1,3", "slop,backlog"],
    ["ci-speed 1 1", "ci-speed,slop"],
    ["all", "all"],
  ])("reads %s", (answer, expected) => {
    expect(parseFocusAnswer(answer, names)).toBe(expected);
  });

  it.each(["", "0", "4", "nope", "1,nope"])("rejects %j", (answer) => {
    expect(() => parseFocusAnswer(answer, names)).toThrow(/Choose goals from 1 to 3/);
  });
});

describe("focus output", () => {
  it("asks for a summary about the goal", () => {
    expect(buildFocusSummaryPrompt("app", "ci-speed")).toContain(getFocus("ci-speed").summary);
  });

  it("accepts a fenced summary and keeps its own fences", () => {
    expect(parseFocusSummary(`\`\`\`markdown\n${SUMMARY}\n\`\`\``, "app")).toBe(SUMMARY);
    expect(parseFocusSummary(SUMMARY, "app")).toBe(SUMMARY);
    expect(() => parseFocusSummary("# app\n", "app")).toThrow(/missing/);
  });

  it("names the goals in labels, and counts them when there are many", () => {
    expect(phaseLabel("process", ["slop", "ci-speed"])).toBe("Review: slop + ci-speed");
    expect(phaseLabel("process", ["a", "b", "c"])).toBe("Review: 3 goals");
  });

  it("saves the goal once and leaves a hand-written one alone", () => {
    persistWorkspaceConfigFocus(workspaceDir, "slop");
    persistWorkspaceConfigFocus(workspaceDir, "ci-speed");
    expect(readWorkspaceConfigFocus(workspaceDir)).toBe("ci-speed");
    const file = path.join(workspaceDir, "slopsec.config.ts");
    fs.writeFileSync(file, 'defineConfig({\n  defaultFocus: "mine",\n});\n');
    persistWorkspaceConfigFocus(workspaceDir, "slop");
    expect(readWorkspaceConfigFocus(workspaceDir)).toBe("mine");
  });
});
