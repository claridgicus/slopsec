import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSetupPlan } from "../setup/plan.js";

afterEach(() => vi.unstubAllEnvs());

/** A workspace whose setup reviewed `app` before. */
function resumableWorkspace(state: Record<string, unknown>): { root: string; workspace: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-plan-"));
  const workspace = path.join(root, ".slopsec");
  const data = path.join(workspace, "data", "app");
  fs.mkdirSync(path.join(data, "setup"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "slopsec.config.ts"), "export default {};\n");
  fs.writeFileSync(path.join(data, "project.json"), "{}");
  fs.writeFileSync(
    path.join(data, "setup", "setup-state.json"),
    JSON.stringify({
      version: 1,
      projectId: "app",
      phases: { info: { status: "complete" } },
      agent: { type: "claude-agent-sdk", model: "saved-model", thinkingLevel: "high" },
      ...state,
    }),
  );
  return { root, workspace };
}

describe("headless setup plan", () => {
  it("is read-only and reports missing identity inputs", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-plan-"));
    fs.writeFileSync(path.join(root, "index.ts"), "export const value = 1;\n");
    const workspace = path.join(root, ".slopsec");

    const plan = await buildSetupPlan({
      workspaceDir: workspace,
      projectRoot: root,
      projectId: "app",
      model: "gpt-5.6-sol",
      agent: "codex",
      focus: "slop",
      modelRoute: { mode: "gateway", provider: "vercel" },
      deterministicProjectName: "slopsec-app-abcd1234",
      env: {},
      runCli: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
    });

    expect(plan.type).toBe("plan");
    expect(plan.repository.files).toBe(1);
    expect(plan.workspace.exists).toBe(false);
    expect(plan.missingInputs).toContain("vercel.authentication");
    expect(plan.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "vercel-login", commands: ["npx vercel login"] }),
        expect.objectContaining({
          id: "vercel-link-workspace",
          commands: [expect.stringContaining(workspace), "npx vercel link"],
        }),
      ]),
    );
    expect(plan.documentation).toMatchObject({
      skill: path.join(workspace, "node_modules", "slopsec", "SKILL.md"),
      gettingStarted: path.join(
        workspace,
        "node_modules",
        "slopsec",
        "dist",
        "docs",
        "getting-started.md",
      ),
    });
    expect(fs.existsSync(workspace)).toBe(false);
  });

  it("checks Vercel authentication in a private temporary directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-plan-"));
    fs.writeFileSync(path.join(root, "index.ts"), "export const value = 1;\n");
    const workspace = path.join(root, ".slopsec");
    fs.mkdirSync(workspace);
    let probeCwd = "";
    const plan = await buildSetupPlan({
      workspaceDir: workspace,
      projectRoot: root,
      projectId: "app",
      model: "gpt-5.6-sol",
      agent: "codex",
      focus: "slop",
      modelRoute: { mode: "gateway", provider: "vercel" },
      deterministicProjectName: "slopsec-app-abcd1234",
      env: {},
      runCli: async (_args, cwd) => {
        probeCwd = cwd;
        expect(fs.readdirSync(cwd)).toEqual([]);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    expect(plan.missingInputs).not.toContain("vercel.authentication");
    expect(path.dirname(probeCwd)).toBe(os.tmpdir());
    expect(fs.existsSync(probeCwd)).toBe(false);
  });

  it("does not ask for a Vercel login on the default proxy route", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-plan-"));
    const runCli = vi.fn(async () => ({ exitCode: 1, stdout: "", stderr: "" }));
    const plan = await buildSetupPlan({
      workspaceDir: path.join(root, ".slopsec"),
      projectRoot: root,
      projectId: "app",
      model: "claude-opus-5-6",
      agent: "claude",
      focus: "slop",
      deterministicProjectName: "slopsec-app-abcd1234",
      env: {},
      runCli,
    });

    expect(runCli).not.toHaveBeenCalled();
    expect(plan.ready).toBe(true);
    expect(plan.vercel.action).toBe("not-required");
  });

  it("plans a resumed run with its saved route and model", async () => {
    const { root, workspace } = resumableWorkspace({
      connection: { route: { mode: "gateway", provider: "vercel" } },
    });
    const plan = await buildSetupPlan({
      workspaceDir: workspace,
      projectRoot: root,
      projectId: "app",
      focus: "slop",
      deterministicProjectName: "slopsec-app-abcd1234",
      env: {},
      runCli: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
    });

    expect(plan.workspace.resumable).toBe(true);
    expect(plan.vercel.action).toBe("discover-cli");
    expect(plan.missingInputs).toEqual(["vercel.authentication"]);
    expect(plan.model).toEqual({
      agent: "claude-agent-sdk",
      model: "saved-model",
      thinkingLevel: "high",
    });
  });

  it("still asks for a model when setup stopped before using one", async () => {
    const { root, workspace } = resumableWorkspace({ phases: {} });
    const plan = await buildSetupPlan({
      workspaceDir: workspace,
      projectRoot: root,
      projectId: "app",
      focus: "slop",
      deterministicProjectName: "slopsec-app-abcd1234",
      env: {},
    });

    expect(plan.missingInputs).toEqual(["model.profile"]);
  });

  it("plans the installer that setup uses, whatever the repository uses", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-plan-"));
    fs.writeFileSync(path.join(root, "package-lock.json"), "{}");
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-plan-bin-"));
    for (const name of ["npm", "pnpm"]) {
      fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv("npm_config_user_agent", "npm/10.0.0");
    const plan = await buildSetupPlan({
      workspaceDir: path.join(root, ".slopsec"),
      projectRoot: root,
      projectId: "app",
      model: "m",
      focus: "slop",
      deterministicProjectName: "slopsec-app-abcd1234",
      env: {},
    });

    expect(plan.install.packageManager).toBe("pnpm");
  });
});
