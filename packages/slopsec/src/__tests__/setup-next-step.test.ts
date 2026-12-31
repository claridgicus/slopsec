import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireSetupLock } from "../setup/lock.js";
import { buildFixPrompt, runSetupNextStep, setupNextSteps } from "../setup/next-step.js";
import { SetupProtocolError } from "../setup/protocol.js";

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const goals = [
  { name: "slop", projectId: "app--slop" },
  { name: "ci-speed", projectId: "app--ci-speed" },
];

function run(step: "revalidate" | "fix" | "exit" | undefined, status = 0) {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(process, "cwd").mockReturnValue("/repo");
  const runCommand = vi.fn((_workspaceDir: string, _args: string[]) => status);
  runSetupNextStep(step, { workspaceDir: "/repo/.slopsec", projectId: "app", goals, runCommand });
  return { output: log.mock.calls.flat().join("\n"), runCommand };
}

function workspaceWithCli(source: string): string {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-next-step-"));
  const dist = path.join(workspace, "node_modules", "slopsec", "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "cli.mjs"), source);
  return workspace;
}

describe("setup next step", () => {
  it("offers revalidation first and says why", () => {
    expect(setupNextSteps.map((option) => option.step)).toEqual(["revalidate", "fix", "exit"]);
    expect(setupNextSteps[0]?.label).toContain("(recommended)");
    expect(setupNextSteps[0]?.detail).toContain("don't hold up");
  });

  it("writes a prompt that exports the findings and asks the agent to judge each one", () => {
    const prompt = buildFixPrompt({
      workspaceDir: "/my repo/.slopsec",
      findingsDir: "/my repo/findings",
      goals,
    }).join("\n");

    expect(prompt).toContain("/my repo/findings:");
    expect(prompt).toContain(
      "(cd '/my repo/.slopsec' && npx slopsec export --project-id app--slop,app--ci-speed --format md-dir --out ../findings)",
    );
    expect(prompt).toContain("for 2 goals:");
    expect(prompt).toContain("decide whether the issue is real");
  });

  it.each(["exit", undefined] as const)("does nothing for %s", (step) => {
    const { output, runCommand } = run(step);

    expect(output).toBe("");
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("prints the fix prompt without running a command", () => {
    const { output, runCommand } = run("fix");

    expect(output).toContain("Fix the findings with your coding agent");
    expect(output).toContain("(cd /repo/.slopsec && npx slopsec export --project-id app--slop");
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("revalidates in the workspace, then prints the fix prompt", () => {
    const { output, runCommand } = run("revalidate");

    expect(runCommand).toHaveBeenCalledWith("/repo/.slopsec", [
      "revalidate",
      "--project-id",
      "app",
      "--focus",
      "slop,ci-speed",
    ]);
    expect(output).toContain(
      "Same as: cd .slopsec && npx slopsec revalidate --project-id app --focus slop,ci-speed",
    );
    expect(output).toContain("Next: fix the findings with your coding agent");
    expect(output).toContain("npx slopsec export --project-id app--slop");
    expect(process.exitCode).toBeUndefined();
  });

  it("keeps the exit code of an interrupted revalidation and says how to resume", () => {
    const { output } = run("revalidate", 130);

    expect(process.exitCode).toBe(130);
    expect(output).toContain("Revalidation stopped before it finished");
    expect(output).toContain(
      "cd .slopsec && npx slopsec revalidate --project-id app --focus slop,ci-speed",
    );
    expect(output).not.toContain("npx slopsec export");
  });

  it("holds the setup lock during the revalidation and turns a signal into an exit code", () => {
    const workspace = workspaceWithCli(
      [
        'import fs from "node:fs";',
        'if (!fs.existsSync(".slopsec-setup.lock")) process.exit(3);',
        'process.kill(process.pid, "SIGTERM");',
        "setTimeout(() => undefined, 10_000);",
      ].join("\n"),
    );

    runSetupNextStep("revalidate", { workspaceDir: workspace, projectId: "app", goals });

    expect(process.exitCode).toBe(143);
    expect(fs.existsSync(path.join(workspace, ".slopsec-setup.lock"))).toBe(false);
  });

  it("doesn't revalidate while another setup holds the workspace", () => {
    const workspace = workspaceWithCli("process.exit(0);");
    const release = acquireSetupLock(workspace);

    expect(() =>
      runSetupNextStep("revalidate", { workspaceDir: workspace, projectId: "app", goals }),
    ).toThrow(SetupProtocolError);
    release();
  });
});
