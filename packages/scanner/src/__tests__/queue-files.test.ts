import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAllFileRecords, readFileRecord, readRunMeta, writeFileRecord } from "@slopsec/core";
import { afterEach, describe, expect, it } from "vitest";
import { queueFiles } from "../index.js";

let cleanups: Array<() => void> = [];

afterEach(() => {
  for (const c of cleanups.reverse()) c();
  cleanups = [];
});

function makeProject(files: Record<string, string>): { root: string; projectId: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-scanfiles-"));
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-data-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  process.env.SLOPSEC_DATA_ROOT = dataRoot;
  // Generate a unique project id per test so concurrent vitest workers
  // don't trip over each other's data dirs.
  const projectId = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  cleanups.push(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
    delete process.env.SLOPSEC_DATA_ROOT;
  });
  return { root, projectId };
}

describe("queueFiles()", () => {
  it("writes a FileRecord for every listed file", async () => {
    const { root, projectId } = makeProject({
      "src/no-match.txt": "this is a plain text file with no matchable content\n",
      "src/maybe-hit.ts": "import { something } from './x';\n",
    });

    const result = await queueFiles({
      projectId,
      root,
      filePaths: ["src/no-match.txt", "src/maybe-hit.ts"],
      source: "files:test",
    });

    expect(result.filesScanned).toBe(2);

    const records = loadAllFileRecords(projectId);
    expect(records).toHaveLength(2);
    const paths = records.map((r) => r.filePath).sort();
    expect(paths).toEqual(["src/maybe-hit.ts", "src/no-match.txt"]);

    const noMatch = readFileRecord(projectId, "src/no-match.txt");
    expect(noMatch).not.toBeNull();
    expect(noMatch!.fileHash.length).toBeGreaterThan(0);
    expect(noMatch!.lastScannedRunId).toBe(result.runId);
  });

  it("records mode='files' + source label in run-meta", async () => {
    const { root, projectId } = makeProject({ "a.js": "const x = 1;\n" });
    const result = await queueFiles({
      projectId,
      root,
      filePaths: ["a.js"],
      source: "git-diff:origin/main",
    });
    const meta = readRunMeta(projectId, result.runId);
    expect(meta.scannerConfig?.mode).toBe("files");
    expect(meta.scannerConfig?.source).toBe("git-diff:origin/main");
    expect(meta.scannerConfig?.fileCount).toBe(1);
  });

  it("skips listed paths that don't exist on disk", async () => {
    const { root, projectId } = makeProject({ "real.ts": "x\n" });
    const result = await queueFiles({
      projectId,
      root,
      filePaths: ["real.ts", "ghost.ts"],
    });
    expect(result.filesScanned).toBe(1);
    // The ghost path produces no record.
    const records = loadAllFileRecords(projectId);
    expect(records.map((r) => r.filePath)).toEqual(["real.ts"]);
  });

  it("keeps an unchanged file's findings when it is queued again", async () => {
    const { root, projectId } = makeProject({ "src/x.ts": "const q = 1;\n" });
    await queueFiles({ projectId, root, filePaths: ["src/x.ts"] });
    const before = readFileRecord(projectId, "src/x.ts")!;
    writeFileRecord({ ...before, status: "analyzed" });

    const { runId } = await queueFiles({ projectId, root, filePaths: ["src/x.ts"] });
    expect(readFileRecord(projectId, "src/x.ts")).toMatchObject({
      status: "analyzed",
      fileHash: before.fileHash,
      lastScannedRunId: runId,
    });
  });
});
