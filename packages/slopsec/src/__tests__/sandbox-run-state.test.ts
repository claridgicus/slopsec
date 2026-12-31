import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { deleteRunState, loadRunState, saveRunState, updateRunState } from "../sandbox/state.js";
import type { SandboxRunState } from "../sandbox/types.js";
import { tempDataRoot } from "./temp-data-root.js";

describe("sandbox run state for attached runs", () => {
  const root = tempDataRoot();

  function state(): SandboxRunState {
    return {
      runId: "sbx-20261119000000-0000000000000000",
      projectId: "p",
      command: "process",
      launchedAt: new Date(0).toISOString(),
      sandboxes: [
        { sandboxId: "sbx_a", cmdId: "cmd_a", index: 0, manifest: ["a.ts"], workerRunId: "run_a" },
        { sandboxId: "sbx_b", cmdId: "cmd_b", index: 1, manifest: ["b.ts"], workerRunId: "run_b" },
      ],
    };
  }

  it("shrinks the saved state as sandboxes finish, leaving only what collect still needs", () => {
    const s = state();
    saveRunState(s);
    s.sandboxes = s.sandboxes.filter((e) => e.index !== 0);
    updateRunState(s);
    expect(loadRunState("p", s.runId).sandboxes.map((e) => e.sandboxId)).toEqual(["sbx_b"]);
    const dir = path.join(root.path, "p", "sandbox-runs");
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    deleteRunState("p", s.runId);
    expect(() => loadRunState("p", s.runId)).toThrow();
  });
});
