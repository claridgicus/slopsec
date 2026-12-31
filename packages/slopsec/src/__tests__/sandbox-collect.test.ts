import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDataRoot } from "./temp-data-root.js";

const h = vi.hoisted(() => ({ stops: [] as string[], lookups: [] as object[] }));

vi.mock("@vercel/sandbox", async (orig) => {
  const actual = await orig<typeof import("@vercel/sandbox")>();
  const exitCodes: Record<string, number> = { ok: 0, failed: 1, dlfail: 0 };
  return {
    ...actual,
    Sandbox: {
      get: async (params: { sandboxId: string }) => {
        const { sandboxId } = params;
        h.lookups.push(params);
        if (sandboxId === "gone")
          throw new actual.APIError(new Response(null, { status: 410 }), {
            message: "Status code 410 is not ok",
          });
        if (sandboxId === "unreachable") throw new Error("fetch failed");
        if (sandboxId === "notfound")
          throw new actual.APIError(new Response(null, { status: 404 }), { message: "not found" });
        return {
          sandboxId,
          getCommand: async () => {
            if (sandboxId === "cmd404")
              throw new actual.APIError(new Response(null, { status: 404 }), { message: "no cmd" });
            return { exitCode: exitCodes[sandboxId], async *logs() {} };
          },
          stop: async () => {
            h.stops.push(sandboxId);
          },
        };
      },
    },
  };
});

vi.mock("../sandbox/download.js", () => ({
  downloadResults: async (sandbox: { sandboxId: string }) => {
    if (sandbox.sandboxId === "dlfail") throw new Error("tar failed");
    return 0;
  },
}));

const { collect } = await import("../sandbox/orchestrator.js");
const { loadRunState, saveRunState } = await import("../sandbox/state.js");

describe("collect", () => {
  tempDataRoot();
  beforeEach(() => {
    h.stops = [];
    h.lookups = [];
  });

  it("keeps only the sandboxes a later collect can still act on", async () => {
    const runId = "sbx-20261122000000-0123456789abcdef";
    const ids = ["ok", "failed", "dlfail", "gone", "unreachable", "notfound", "cmd404"];
    saveRunState({
      runId,
      projectId: "p",
      command: "process",
      launchedAt: new Date().toISOString(),
      sandboxes: ids.map((sandboxId, index) => ({
        sandboxId,
        cmdId: `cmd_${sandboxId}`,
        index,
        manifest: [`${sandboxId}.ts`],
        workerRunId: `run_${sandboxId}`,
      })),
      reserved: [{ index: 9, manifest: ["never-dispatched.ts"] }],
    });

    const logs: string[] = [];
    const results = await collect("p", runId, (m) => logs.push(m));

    expect(results.map((r) => r.success)).toEqual([true, false, false, false, false, false, false]);
    // Finished and salvaged sandboxes were stopped; the one whose download
    // failed is left running for another try.
    expect(h.stops.sort()).toEqual(["failed", "ok"]);
    const left = loadRunState("p", runId);
    // A 404 from Sandbox.get means the sandbox no longer exists; a 404 from
    // a command lookup on a sandbox that does exist is kept for another try.
    expect(left.sandboxes.map((e) => e.sandboxId).sort()).toEqual([
      "cmd404",
      "dlfail",
      "unreachable",
    ]);
    expect(left.reserved).toEqual([]);
    expect(logs.at(-1)).toMatch(/keeping 3 in the run state/);
  });
});
