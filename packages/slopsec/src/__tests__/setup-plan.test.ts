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
  it("is read-only and points at the documentation", async () => {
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
      modelRoute: { mode: "local", provider: "local" },
    });

    expect(plan.type).toBe("plan");
    expect(plan.estimate).toEqual({
      files: 1,
      reference: { model: "claude-opus-5-6", thinkingLevel: "medium", usd: 0.21 },
    });
    expect(plan.repository.files).toBe(1);
    expect(plan.workspace.exists).toBe(false);
    expect(plan.ready).toBe(true);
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

  it("plans a resumed run with its saved route and model", async () => {
    const { root, workspace } = resumableWorkspace({
      connection: { route: { mode: "local", provider: "local" } },
    });
    const plan = await buildSetupPlan({
      workspaceDir: workspace,
      projectRoot: root,
      projectId: "app",
      focus: "slop",
    });

    expect(plan.workspace.resumable).toBe(true);
    expect(plan.ready).toBe(true);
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
    });

    expect(plan.missingInputs).toEqual(["model"]);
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
    });

    expect(plan.install.packageManager).toBe("pnpm");
  });
});
