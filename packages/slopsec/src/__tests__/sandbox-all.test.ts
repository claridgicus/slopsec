import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sandboxAllCommand } from "../commands/sandbox-all.js";
import { orchestrate } from "../sandbox/orchestrator.js";
import type { SandboxConfig } from "../sandbox/types.js";
import { analysis, useDataRoot, writeProject, writeRecord } from "./data-root.js";

vi.mock("../sandbox/orchestrator.js", () => ({
  orchestrate: vi.fn(async (_config: SandboxConfig) => []),
  createSpawnLimiter: vi.fn(),
}));
vi.mock("../preflight.js", () => ({
  applyConfiguredModelRoute: vi.fn(async () => undefined),
  assertAgentCredential: vi.fn(),
  assertSandboxCredential: vi.fn(),
}));

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(orchestrate).mockClear();
});

it("counts --reinvestigate waves for the agent that will run, in either flag form", async () => {
  const root = useDataRoot();
  for (const [id, agentType] of [
    ["codex-done", "codex"],
    ["claude-done", "claude-agent-sdk"],
  ]) {
    writeProject(root, id);
    writeRecord(id, {
      analysisHistory: [analysis("r1", { agentType, usage, reinvestigateMarker: 2 })],
    });
  }
  const started = () => vi.mocked(orchestrate).mock.calls.map(([config]) => config.projectId);

  await sandboxAllCommand("process", { args: ["--agent", "codex", "--reinvestigate", "2"] });
  expect(started()).toEqual(["claude-done"]);
  vi.mocked(orchestrate).mockClear();

  const args = ["--agent=claude", "--reinvestigate=2"];
  await sandboxAllCommand("process", { args });
  expect(started()).toEqual(["codex-done"]);
  expect(vi.mocked(orchestrate).mock.calls[0][0]).toMatchObject({
    agentType: "claude-agent-sdk",
    reinvestigate: 2,
    extraArgs: args,
  });
});

it("rejects a bad count before starting any sandbox", async () => {
  useDataRoot();
  await expect(sandboxAllCommand("process", { args: ["--batch-size=0"] })).rejects.toThrow(
    '--batch-size must be a positive whole number, got "0"',
  );
});
