import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SetupWorkflowResult } from "../setup/coordinator.js";
import { createSetupRedactor } from "../setup/redact.js";
import { createSetupReporter, printSetupSummary } from "../setup/reporter.js";

afterEach(() => vi.restoreAllMocks());

/** A finished run with two files reviewed for each goal. */
function reviewed(goals: Record<string, Record<string, number>>, costUsd: number) {
  const totals = (findingsBySeverity: Record<string, number>, count: number) => ({
    analysisCount: 2 * count,
    findingCount: Object.values(findingsBySeverity).reduce((sum, n) => sum + n, 0),
    findingsBySeverity,
    costUsd: costUsd * count,
  });
  const entries = Object.entries(goals);
  return {
    goals: entries.map(([name, severities]) => ({
      name,
      projectId: `app--${name}`,
      remainingFiles: 0,
      processRunId: "run-1",
      process: totals(severities, 1),
    })),
    process: totals(
      Object.assign({}, ...entries.map(([, severities]) => severities)),
      entries.length,
    ),
  };
}

describe("setup reporter", () => {
  it("redacts secrets before rendering or persisting events", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-reporter-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reporter = await createSetupReporter({
      workspaceDir: root,
      projectId: "app",
      focuses: ["slop"],
      noTui: true,
      env: { OPENAI_API_KEY: "sk-super-secret-value" },
    });

    reporter.emit({
      type: "log",
      phase: "install",
      level: "warn",
      message: "provider returned sk-super-secret-value",
    });
    await reporter.close();

    expect(warn).toHaveBeenCalledWith("provider returned [REDACTED]");
    const persisted = fs.readFileSync(reporter.logPath!, "utf8");
    expect(persisted).toContain("[REDACTED]");
    expect(persisted).not.toContain("sk-super-secret-value");
  });

  it("redacts bearer tokens, JWTs, and URL passwords", () => {
    const redact = createSetupRedactor({});
    const value = redact(
      "Bearer abcdefghijklmnop eyJhbGciOiJIUzI1NiJ9.cGF5bG9hZA.c2ln https://user:password@example.com/path",
    );
    expect(value).not.toContain("abcdefghijklmnop");
    expect(value).not.toContain("cGF5bG9hZA");
    expect(value).not.toContain("password");
  });

  it("streams redacted JSONL events without human formatting", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-jsonl-reporter-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const reporter = await createSetupReporter({
      workspaceDir: root,
      projectId: "app",
      focuses: ["slop"],
      outputMode: "jsonl",
      env: { OPENAI_API_KEY: "sk-super-secret-value" },
    });
    reporter.emit({
      type: "log",
      phase: "login",
      level: "warn",
      message: "failed with sk-super-secret-value",
    });

    const payload = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(payload).toMatchObject({
      type: "setup_event",
      event: { type: "log", message: "failed with [REDACTED]" },
    });
  });

  it("renders an explicit machine-readable partial completion", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    printSetupSummary(
      {
        state: { agent: { type: "pi", model: "deepseek/deepseek-v4-flash" } },
        stoppedAfter: "queue",
        goals: [],
      } as unknown as SetupWorkflowResult,
      { workspaceDir: "/repo/.slopsec", projectId: "app", outputMode: "json" },
    );

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      completed: false,
      stoppedAfter: "queue",
      model: { model: "deepseek/deepseek-v4-flash" },
    });
  });

  it("summarizes the durable process run with severity and cost", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(process, "cwd").mockReturnValue("/repo");
    printSetupSummary(
      {
        state: {
          agent: { type: "codex", model: "gpt-5.6-sol", thinkingLevel: "xhigh" },
          connection: {
            project: { teamId: "team_1", projectId: "prj_1" },
            route: { mode: "direct", provider: "openai" },
          },
        },
        ...reviewed({ slop: { HIGH: 1 }, "ci-speed": { MEDIUM: 1 } }, 0.0625),
      } as unknown as SetupWorkflowResult,
      {
        workspaceDir: "/repo/.slopsec",
        projectId: "app",
        logPath: "/repo/.slopsec/data/app/setup/setup.jsonl",
      },
    );

    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("\x1b[");
    expect(output).toContain("Slopsec found");
    expect(output).toContain("potential findings");
    const text = stripVTControlCharacters(output);
    expect(text).toMatch(/│ slop +│ +2 │ +1 │ +0 │ +0 │ +1 │/);
    expect(text).toMatch(/│ ci-speed +│ +2 │ +0 │ +1 │ +0 │ +1 │/);
    expect(text).toMatch(/│ Total +│ +4 │ +1 │ +1 │ +0 │ +2 │/);
    expect(output).toContain("cd .slopsec");
    expect(output).toContain("npx slopsec revalidate --project-id app --focus slop,ci-speed");
    expect(output).toContain(
      "npx slopsec export --project-id app--slop,app--ci-speed --only-true-positive --format md-dir --out ../findings",
    );
    expect(output).toContain("→ ");
    expect(output).toContain("findings/");
    expect(output).toContain(".slopsec/data/app--slop/INFO.md");
    expect(output).not.toContain("/repo/.slopsec");
    expect(output).toContain("gpt-5.6-sol");
    expect(output).toContain("xhigh");
    expect(output).toContain("$0.1250");
  });

  it.each([
    "revalidate",
    "fix",
  ] as const)("leaves the follow-up commands to the chosen %s step", (nextStep) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(process, "cwd").mockReturnValue("/repo");
    printSetupSummary(
      {
        state: { agent: { type: "codex", model: "gpt-5.6-sol" } },
        ...reviewed({ slop: { HIGH: 2 } }, 0.125),
      } as unknown as SetupWorkflowResult,
      { workspaceDir: "/repo/.slopsec", projectId: "app", nextStep },
    );

    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("Slopsec found");
    expect(output).not.toContain("Next: revalidate the findings");
    expect(output).not.toContain("npx slopsec");
    expect(output).toContain(".slopsec/data/app--slop/INFO.md");
  });
});
