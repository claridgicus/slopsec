import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { reconcileWorkspaceConfig } from "../setup/workspace-config.js";

describe("reconcileWorkspaceConfig", () => {
  it("persists the selected route, model combo, and default agent idempotently", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-config-"));
    const configPath = path.join(workspace, "slopsec.config.ts");
    fs.writeFileSync(configPath, "export default defineConfig({ projects: [] });\n");

    const route = {
      mode: "direct" as const,
      provider: "anthropic",
      apiKeyEnv: "MY_KEY",
    };
    reconcileWorkspaceConfig(workspace, route, "claude-agent-sdk", "claude-opus-5", "xhigh");
    reconcileWorkspaceConfig(workspace, route, "claude-agent-sdk", "claude-opus-5", "xhigh");

    const source = fs.readFileSync(configPath, "utf8");
    expect(source.match(/defaultAgent:/g)).toHaveLength(1);
    expect(source).toContain('defaultAgent: "claude-agent-sdk"');
    expect(source.match(/defaultModel:/g)).toHaveLength(1);
    expect(source).toContain('defaultModel: "claude-opus-5"');
    expect(source.match(/defaultThinkingLevel:/g)).toHaveLength(1);
    expect(source).toContain('defaultThinkingLevel: "xhigh"');
    expect(source.match(/<slopsec:model-route>/g)).toHaveLength(1);
  });

  it("leaves hand-written settings alone and never adds a second copy", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-config-"));
    const configPath = path.join(workspace, "slopsec.config.ts");
    const reconcile = (source: string) => {
      fs.writeFileSync(configPath, source);
      reconcileWorkspaceConfig(
        workspace,
        { mode: "local", provider: "local" },
        "codex",
        "other",
        "high",
      );
      return fs.readFileSync(configPath, "utf8");
    };
    const lines = [
      "export default defineConfig({",
      "  ai: {",
      '    mode: "gateway",',
      '    provider: "vercel",',
      "  },",
      '  defaultAgent: "pi", projects: [],',
      '  "defaultModel": "mine",',
      "});",
      "",
    ];
    const added = '  defaultThinkingLevel: "high", // <slopsec:default-thinking-level>';
    expect(reconcile(lines.join("\n"))).toBe([lines[0], added, ...lines.slice(1)].join("\n"));

    const inline =
      'defineConfig({ projects: [], ai: route, defaultAgent, defaultModel: "a", defaultThinkingLevel: "low" });\n';
    expect(reconcile(inline)).toBe(inline);
  });
});
