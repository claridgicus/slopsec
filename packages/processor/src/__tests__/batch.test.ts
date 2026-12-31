import type { FileRecord } from "@slopsec/core";
import { describe, expect, it } from "vitest";
import { batchFiles } from "../batch.js";

function makeRecord(filePath: string): FileRecord {
  return {
    filePath,
    projectId: "test",
    lastScannedAt: "2026-04-01T00:00:00Z",
    lastScannedRunId: "run1",
    fileHash: "abc",
    findings: [],
    analysisHistory: [],
    status: "pending",
  };
}

describe("batchFiles", () => {
  it("merges small directories into one batch", () => {
    const records = [
      makeRecord("src/api/a.ts"),
      makeRecord("src/api/b.ts"),
      makeRecord("src/lib/c.ts"),
    ];
    const batches = batchFiles(records, 10);
    expect(batches.length).toBe(1);
    expect(batches[0].length).toBe(3);
  });

  it("splits large groups", () => {
    const records = Array.from({ length: 15 }, (_, i) => makeRecord(`src/api/file${i}.ts`));
    const batches = batchFiles(records, 5);
    expect(batches.length).toBe(3);
    expect(batches[0].length).toBe(5);
  });

  it("returns empty array for no records", () => {
    expect(batchFiles([], 10)).toEqual([]);
  });

  it("keeps each directory together when both do not fit in one batch", () => {
    const files = [
      "src/a/1.ts",
      "src/b/1.ts",
      "src/a/2.ts",
      "src/b/2.ts",
      "src/a/3.ts",
      "src/b/3.ts",
    ];
    const batches = batchFiles(files.map(makeRecord), 4);
    expect(batches.map((b) => b.map((r) => r.filePath))).toEqual([
      ["src/a/1.ts", "src/a/2.ts", "src/a/3.ts"],
      ["src/b/1.ts", "src/b/2.ts", "src/b/3.ts"],
    ]);
  });

  it.each([
    [0, 5],
    [Number.NaN, 5],
    [-1, 1],
  ])("falls back to a usable size for %s", (maxSize, largest) => {
    const records = Array.from({ length: 12 }, (_, i) => makeRecord(`src/${i}.ts`));
    const batches = batchFiles(records, maxSize);
    expect(batches.flat()).toHaveLength(12);
    expect(Math.max(...batches.map((b) => b.length))).toBe(largest);
  });
});
