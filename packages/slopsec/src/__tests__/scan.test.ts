import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { scanCommand } from "../commands/scan.js";
import { useDataRoot } from "./data-root.js";

it("remembers the root of a project that isn't in the config", async () => {
  const root = useDataRoot();
  const target = path.join(root, "target");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "a.ts"), "export const a = 1;\n");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await expect(scanCommand({ projectId: "app", focus: "slop" })).rejects.toThrow(/No root path/);
    await scanCommand({ projectId: "app", focus: "slop", root: target });
    log.mockClear();
    await scanCommand({ projectId: "app", focus: "slop" });
    expect(log.mock.calls.join("\n")).toContain(`Scanning\x1b[0m ${target}`);
  } finally {
    log.mockRestore();
  }
});
