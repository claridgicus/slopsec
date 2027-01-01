import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLoadedConfig } from "@slopsec/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { processCommand } from "../commands/process.js";
import { applyConfiguredModelRoute, assertAgentCredential } from "../preflight.js";

/** Start from a clean environment. `vi.unstubAllEnvs` puts the variables back. */
function clearEnv(...names: string[]): void {
  for (const name of names) vi.stubEnv(name, undefined);
}

afterEach(() => {
  vi.unstubAllEnvs();
  setLoadedConfig({ projects: [] });
});

describe("applyConfiguredModelRoute", () => {
  it("rehydrates a persisted direct route from its named variable", async () => {
    setLoadedConfig({
      projects: [],
      ai: { mode: "direct", provider: "openai", apiKeyEnv: "MY_OPENAI_KEY" },
    });
    const env = { MY_OPENAI_KEY: "secret" };
    const resolved = await applyConfiguredModelRoute("codex", env);
    expect(resolved?.credentialEnv).toBe("MY_OPENAI_KEY");
    expect(env).toMatchObject({
      OPENAI_API_KEY: "secret",
      OPENAI_BASE_URL: "https://api.openai.com/v1",
    });
  });

  it("leaves a local-subscription route entirely to machine-wide agent logins", async () => {
    setLoadedConfig({ projects: [], ai: { mode: "local", provider: "local" } });
    const env = {};
    await expect(applyConfiguredModelRoute("codex", env)).resolves.toBeUndefined();
    await expect(applyConfiguredModelRoute("claude-agent-sdk", env)).resolves.toBeUndefined();
    expect(env).toEqual({});
  });

  it("ignores a persisted route that is incompatible with the requested harness", async () => {
    setLoadedConfig({
      projects: [],
      ai: { mode: "direct", provider: "openai", apiKeyEnv: "MY_OPENAI_KEY" },
    });
    const env = { MY_OPENAI_KEY: "secret" };
    await expect(applyConfiguredModelRoute("claude-agent-sdk", env)).resolves.toBeUndefined();
    expect(env).toEqual({ MY_OPENAI_KEY: "secret" });
  });
});

describe("assertAgentCredential", () => {
  let emptyClaudeHome: string;
  let emptyCodexHome: string;
  let emptyPathDir: string;
  beforeEach(() => {
    clearEnv("ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "MARTIAN_API_KEY");
    // Point CLAUDE_HOME / CODEX_HOME and PATH at empty tmp dirs so the
    // suite is hermetic — the dev running tests may have a real
    // ~/.codex/auth.json or `claude` on $PATH, which would cause
    // "no token" tests to incorrectly pass.
    emptyClaudeHome = mkdtempSync(join(tmpdir(), "slopsec-claude-home-"));
    emptyCodexHome = mkdtempSync(join(tmpdir(), "slopsec-codex-home-"));
    emptyPathDir = mkdtempSync(join(tmpdir(), "slopsec-empty-path-"));
    const piHome = join(emptyCodexHome, "pi-agent");
    mkdirSync(piHome, { recursive: true });
    vi.stubEnv("CLAUDE_HOME", emptyClaudeHome);
    vi.stubEnv("CODEX_HOME", emptyCodexHome);
    vi.stubEnv("PI_CODING_AGENT_DIR", piHome);
    vi.stubEnv("PATH", emptyPathDir);
  });
  afterEach(() => {
    rmSync(emptyClaudeHome, { recursive: true, force: true });
    rmSync(emptyCodexHome, { recursive: true, force: true });
    rmSync(emptyPathDir, { recursive: true, force: true });
  });

  it("passes for claude-agent-sdk when ANTHROPIC_AUTH_TOKEN is set", () => {
    process.env.ANTHROPIC_AUTH_TOKEN = "x";
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
  });

  it("passes for direct Anthropic when ANTHROPIC_API_KEY is set", () => {
    process.env.ANTHROPIC_API_KEY = "x";
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
  });

  it("throws actionable message for claude-agent-sdk when no token and no claude CLI", () => {
    expect(() => assertAgentCredential("claude-agent-sdk")).toThrow(/--agent claude/);
    expect(() => assertAgentCredential("claude-agent-sdk")).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => assertAgentCredential("claude-agent-sdk")).toThrow(
      /https:\/\/github\.com\/claridgicus\/slopsec\/blob\/main\/docs\/models\.md/,
    );
  });

  it("passes for claude-agent-sdk when `claude` is on PATH (subscription mode)", () => {
    writeFileSync(join(emptyPathDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
  });

  it("passes for codex when OPENAI_API_KEY is set", () => {
    process.env.OPENAI_API_KEY = "x";
    expect(() => assertAgentCredential("codex")).not.toThrow();
  });

  it("passes for codex when only ANTHROPIC token is set (proxy token)", () => {
    process.env.ANTHROPIC_AUTH_TOKEN = "x";
    expect(() => assertAgentCredential("codex")).not.toThrow();
  });

  it("passes for codex when ~/.codex/auth.json exists (subscription mode)", () => {
    writeFileSync(join(emptyCodexHome, "auth.json"), "{}");
    expect(() => assertAgentCredential("codex")).not.toThrow();
  });

  it("does not let claude subscription unlock codex", () => {
    writeFileSync(join(emptyPathDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    // No codex auth.json → still throws.
    expect(() => assertAgentCredential("codex")).toThrow(/OPENAI_API_KEY/);
  });

  it("skips the credential check for custom plugin agents", () => {
    // Tests use this so a stub agent registered via plugins[] doesn't
    // require fake ANTHROPIC_AUTH_TOKEN env vars.
    expect(() => assertAgentCredential("stub")).not.toThrow();
    expect(() => assertAgentCredential("anything-else")).not.toThrow();
  });

  it("skips all env-var checks when the configured route is local subscriptions", () => {
    setLoadedConfig({ projects: [], ai: { mode: "local", provider: "local" } });
    // Nothing set anywhere — no env vars, no CLI on PATH, no auth.json.
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
    expect(() => assertAgentCredential("codex")).not.toThrow();
    expect(() => assertAgentCredential("pi")).not.toThrow();
  });

  it("passes for pi when a custom --ai-api-key-env is set", () => {
    process.env.MARTIAN_API_KEY = "martian-key";
    expect(() => assertAgentCredential("pi", { aiApiKeyEnv: "MARTIAN_API_KEY" })).not.toThrow();
  });

  it("passes for pi when local Pi auth exists", () => {
    const piHome = process.env.PI_CODING_AGENT_DIR!;
    writeFileSync(join(piHome, "auth.json"), "{}");
    expect(() => assertAgentCredential("pi")).not.toThrow();
  });

  it("lets process use a configured custom Pi route when only its own key is set", async () => {
    clearEnv("SLOPSEC_PI_AI_BASE_URL");
    vi.stubEnv("MARTIAN_KEY", "secret");
    setLoadedConfig({
      projects: [],
      ai: {
        mode: "custom",
        provider: "martian",
        apiKeyEnv: "MARTIAN_KEY",
        baseUrl: "https://api.martian.example/v1",
        credentialHeader: { name: "authorization", scheme: "bearer" },
      },
    });
    const root = mkdtempSync(join(tmpdir(), "slopsec-pi-route-"));
    const originalCwd = process.cwd();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      writeFileSync(join(root, "image.bin"), "");
      process.chdir(root);
      // No goal covers this file, so the command ends before it calls a model.
      await processCommand({
        root,
        agent: "pi",
        model: "martian/m",
        focus: "slop",
        files: "image.bin",
      });
      expect(log.mock.calls.flat().join("\n")).toContain("Nothing to process");
    } finally {
      process.chdir(originalCwd);
      log.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
