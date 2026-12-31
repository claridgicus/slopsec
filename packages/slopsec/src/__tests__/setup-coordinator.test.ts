import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig, type FileRecord, setLoadedConfig } from "@slopsec/core";
import { describe, expect, it, vi } from "vitest";
import { applyAiGatewayDefaults } from "../preflight.js";
import { runSetupWorkflow, type SetupWorkflowOptions } from "../setup/coordinator.js";
import type { SetupReporter } from "../setup/reporter.js";

vi.mock("@vercel/oidc", () => ({
  getVercelOidcToken: async () => process.env.VERCEL_OIDC_TOKEN,
}));

const silentReporter: SetupReporter = {
  interactive: false,
  emit() {},
  suspend: (work) => work(),
  async close() {},
};

describe("one-shot setup coordinator", () => {
  it("honors a local route selected during setup despite ambient workspace OIDC", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-local-route-"));
    const workspace = path.join(root, ".slopsec");
    const project = path.join(root, "app");
    fs.mkdirSync(path.join(workspace, "data", "app"), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(workspace, "package.json"), '{"private":true}\n');
    fs.writeFileSync(
      path.join(workspace, "slopsec.config.ts"),
      `const defineConfig = <T>(config: T): T => config;\nexport default defineConfig({ projects: [{ id: "app", root: "../app" }] });\n`,
    );

    const names = [
      "VERCEL_OIDC_TOKEN",
      "AI_GATEWAY_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "OPENAI_API_KEY",
      "ANTHROPIC_BASE_URL",
      "OPENAI_BASE_URL",
    ];
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    for (const name of names) delete process.env[name];

    try {
      process.env.VERCEL_OIDC_TOKEN = "oidc-tok";
      await applyAiGatewayDefaults();
      expect(process.env.AI_GATEWAY_API_KEY).toBe("oidc-tok");
      expect(process.env.OPENAI_API_KEY).toBe("oidc-tok");

      await runSetupWorkflow({
        workspaceDir: workspace,
        projectId: "app",
        projectRoot: project,
        agent: "codex",
        modelRoute: { mode: "local", provider: "local" },
        through: "login",
        services: {
          install: async () => {
            fs.mkdirSync(path.join(workspace, "node_modules", "slopsec"), { recursive: true });
            return { packageManager: "npm", version: "test", installed: true };
          },
          connect: async () => {
            expect(process.env.VERCEL_OIDC_TOKEN).toBe("oidc-tok");
            expect(process.env.AI_GATEWAY_API_KEY).toBeUndefined();
            expect(process.env.OPENAI_API_KEY).toBeUndefined();
            expect(process.env.OPENAI_BASE_URL).toBeUndefined();
            return { route: { mode: "local", provider: "local" } };
          },
        },
        reporter: silentReporter,
      });

      expect(fs.readFileSync(path.join(workspace, "slopsec.config.ts"), "utf8")).toContain(
        'ai: {"mode":"local","provider":"local"}',
      );
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      setLoadedConfig({ projects: [] });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("short-circuits completed install, login, summary, and review phases", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-one-shot-"));
    const workspace = path.join(root, ".slopsec");
    const project = path.join(root, "app");
    fs.mkdirSync(path.join(workspace, "data", "app"), { recursive: true });
    fs.mkdirSync(path.join(project, "src"), { recursive: true });
    fs.writeFileSync(path.join(project, "src", "route.ts"), "export const GET = () => 'ok';\n");
    fs.writeFileSync(path.join(workspace, "package.json"), '{"private":true}\n');
    fs.writeFileSync(
      path.join(workspace, "slopsec.config.ts"),
      `const defineConfig = <T>(config: T): T => config;\nexport default defineConfig({ projects: [{ id: "app", root: "../app" }] });\n`,
    );

    const install = vi.fn(async ({ workspaceDir }: { workspaceDir: string }) => {
      fs.mkdirSync(path.join(workspaceDir, "node_modules", "slopsec"), { recursive: true });
      return { packageManager: "pnpm" as const, version: "test", installed: true };
    });
    const connect = vi.fn(async (_options: SetupWorkflowOptions) => ({
      project: "linked",
      route: { mode: "direct", provider: "anthropic", apiKeyEnv: "MY_ANTHROPIC_KEY" },
    }));
    const summarize = vi.fn(
      async () =>
        "# app\n\n## What this codebase does\nApp.\n\n## How it is built, tested, and run\nnpm.\n\n## Where to look\nRoutes.\n\n## Intentional choices\nNone found.",
    );
    const queueFiles = vi.fn(async () => ({ runId: "scan-1", filesScanned: 1 }));
    const record = {
      filePath: "src/route.ts",
      projectId: "app--slop",
      lastScannedAt: "now",
      lastScannedRunId: "scan-1",
      fileHash: "hash",
      findings: [],
      analysisHistory: [],
      status: "pending",
    } as FileRecord;
    const process = vi.fn(async () => {
      record.status = "analyzed";
      return { runId: "process-1", analysisCount: 1, findingCount: 0, errorBatchCount: 0 };
    });
    const services = {
      install,
      connect,
      summarize,
      queueFiles,
      process,
      loadRecords: () => [record],
    };
    const options = {
      workspaceDir: workspace,
      projectId: "app",
      projectRoot: project,
      focus: "slop",
      agent: "claude",
      model: "test-model",
      thinkingLevel: "high",
      modelRoute: {
        mode: "direct" as const,
        provider: "anthropic",
        apiKeyEnv: "MY_ANTHROPIC_KEY",
      },
      services,
      reporter: silentReporter,
    };

    const first = await runSetupWorkflow(options);
    const second = await runSetupWorkflow({
      workspaceDir: workspace,
      projectId: "app",
      projectRoot: project,
      focus: "slop",
      services,
      reporter: silentReporter,
    });
    const queueOnly = await runSetupWorkflow({
      workspaceDir: workspace,
      projectId: "app",
      projectRoot: project,
      focus: "slop",
      through: "queue",
      services,
      reporter: silentReporter,
    });

    expect(first.goals[0].processRunId).toBe("process-1");
    expect(second.goals[0].processRunId).toBe("process-1");
    expect(queueOnly).toMatchObject({ stoppedAfter: "queue" });
    expect(install).toHaveBeenCalledTimes(3);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(process).toHaveBeenCalledTimes(1);
    expect(install.mock.calls[0]?.[0]).toMatchObject({ force: true });
    expect(install.mock.calls[1]?.[0]).not.toHaveProperty("force");
    expect(connect.mock.calls[0]?.[0]).toMatchObject({
      modelRoute: { mode: "direct", provider: "anthropic", apiKeyEnv: "MY_ANTHROPIC_KEY" },
    });
    expect(connect.mock.calls[1]?.[0]).toMatchObject({
      modelRoute: { mode: "direct", provider: "anthropic", apiKeyEnv: "MY_ANTHROPIC_KEY" },
    });
    const config = fs.readFileSync(path.join(workspace, "slopsec.config.ts"), "utf8");
    expect(config).toContain('defaultAgent: "claude-agent-sdk"');
    expect(config).toContain('defaultModel: "test-model"');
    expect(config).toContain('defaultThinkingLevel: "high"');
    expect(config).toContain('ai: {"mode":"direct","provider":"anthropic"');
  });

  it("warns when the config keeps its own model instead of this run's", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-own-model-"));
    const workspace = path.join(root, ".slopsec");
    fs.mkdirSync(path.join(workspace, "data", "app"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "package.json"), '{"private":true}\n');
    const configPath = path.join(workspace, "slopsec.config.ts");
    fs.writeFileSync(
      configPath,
      `const defineConfig = <T>(config: T): T => config;\nexport default defineConfig({\n  defaultModel: "mine",\n  projects: [{ id: "app", root: ".." }],\n});\n`,
    );
    const emit = vi.fn();
    try {
      await runSetupWorkflow({
        workspaceDir: workspace,
        projectId: "app",
        projectRoot: root,
        agent: "codex",
        model: "other",
        modelRoute: { mode: "local", provider: "local" },
        through: "login",
        reporter: { ...silentReporter, emit },
        services: {
          install: async () => ({ packageManager: "npm", version: "test", installed: true }),
          connect: async () => ({}),
        },
      });

      expect(fs.readFileSync(configPath, "utf8").match(/defaultModel/g)).toHaveLength(1);
      const warnings = emit.mock.calls.map(([event]) => event).filter((e) => e.level === "warn");
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toContain("This run's defaultModel differs");
    } finally {
      setLoadedConfig({ projects: [] });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("doesn't pay for a summary when the config has infoMarkdown", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-own-info-"));
    const workspace = path.join(root, ".slopsec");
    fs.mkdirSync(path.join(workspace, "data", "app"), { recursive: true });
    fs.writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(workspace, "package.json"), '{"private":true}\n');
    fs.writeFileSync(
      path.join(workspace, "slopsec.config.ts"),
      `const defineConfig = <T>(config: T): T => config;\nexport default defineConfig({\n  projects: [{ id: "app", root: "..", infoMarkdown: "Ours." }],\n});\n`,
    );
    const summarize = vi.fn(async () => "generated");
    try {
      const result = await runSetupWorkflow({
        workspaceDir: workspace,
        projectId: "app",
        projectRoot: root,
        focus: "slop",
        agent: "codex",
        model: "m",
        modelRoute: { mode: "local", provider: "local" },
        through: "summary",
        reporter: silentReporter,
        services: {
          install: async () => ({ packageManager: "npm", version: "test", installed: true }),
          connect: async () => ({}),
          summarize,
        },
      });
      expect(result.stoppedAfter).toBe("summary");
      expect(summarize).not.toHaveBeenCalled();
    } finally {
      setLoadedConfig({ projects: [] });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses the new harness default model instead of a previous harness model", async () => {
    setLoadedConfig(defineConfig({ projects: [], defaultAgent: "codex", defaultModel: "gpt-old" }));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-agent-switch-"));
    const workspace = path.join(root, ".slopsec");
    const project = path.join(root, "app");
    fs.mkdirSync(path.join(workspace, "data", "app", "setup"), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(workspace, "package.json"), '{"private":true}\n');
    fs.writeFileSync(
      path.join(workspace, "data", "app", "setup", "setup-state.json"),
      `${JSON.stringify({
        version: 1,
        projectId: "app",
        targetRoot: project,
        phases: {},
        agent: { type: "codex", model: "gpt-old" },
        updatedAt: new Date().toISOString(),
      })}\n`,
    );

    const result = await runSetupWorkflow({
      workspaceDir: workspace,
      projectId: "app",
      projectRoot: project,
      focus: "slop",
      agent: "claude",
      through: "install",
      services: {
        install: async () => ({ packageManager: "pnpm", version: "test", installed: true }),
      },
      reporter: silentReporter,
    });

    expect(result.state.agent).toMatchObject({
      type: "claude-agent-sdk",
      model: "claude-opus-5-6",
    });
  });
});
