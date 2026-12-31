import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ exitCode: 1, stop: vi.fn(async () => {}) }));

vi.mock("@vercel/sandbox", async (orig) => ({
  ...(await orig<typeof import("@vercel/sandbox")>()),
  Sandbox: {
    create: async () => ({
      sandboxId: "sbx",
      stop: h.stop,
      runCommand: async ({ cmd }: { cmd: string }) => ({
        // Only the proxy readiness check runs through bash.
        exitCode: cmd === "bash" ? h.exitCode : 0,
        stdout: async () => "",
        stderr: async () => "",
      }),
    }),
  },
}));

const { spawnFromSnapshot } = await import("../sandbox/setup.js");

const spawn = () =>
  spawnFromSnapshot({
    snapshotId: "snap",
    agentType: "claude-agent-sdk",
    vcpus: 2,
    timeout: 60_000,
    mode: "installed",
    onLog: () => {},
  });

describe("spawnFromSnapshot", () => {
  beforeEach(() => {
    h.stop.mockClear();
  });

  it("stops the sandbox when setup after Sandbox.create fails", async () => {
    h.exitCode = 1;
    await expect(spawn()).rejects.toThrow(/request-proxy failed to start/);
    expect(h.stop).toHaveBeenCalledTimes(1);
  });

  it("leaves the sandbox running when setup succeeds", async () => {
    h.exitCode = 0;
    await expect(spawn()).resolves.toMatchObject({ sandboxId: "sbx" });
    expect(h.stop).not.toHaveBeenCalled();
  });
});
