import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type FileRecord, writeFileRecord } from "@slopsec/core";
import { beforeEach, describe, expect, it } from "vitest";
import { hasLiveLock, partitionFiles } from "../sandbox/partitioner.js";
import { tempDataRoot } from "./temp-data-root.js";

const P = "proj";

const root = tempDataRoot();

beforeEach(() => {
  for (const dir of ["runs", "sandbox-runs"]) {
    fs.mkdirSync(path.join(root.path, P, dir), { recursive: true });
  }
});

function meta(runId: string, phase: "running" | "done", hostname = "sandbox-host", pid = 23) {
  fs.writeFileSync(
    path.join(root.path, P, "runs", `${runId}.json`),
    JSON.stringify({
      runId,
      projectId: P,
      rootPath: "/vercel/sandbox/target",
      createdAt: new Date().toISOString(),
      type: "process",
      phase,
      pid,
      hostname,
      stats: {},
    }),
  );
}

function rec(
  filePath: string,
  status: FileRecord["status"],
  lock?: { run: string; ageMs: number },
  findings: FileRecord["findings"] = [],
): FileRecord {
  const r: FileRecord = {
    filePath,
    projectId: P,
    lastScannedAt: new Date().toISOString(),
    lastScannedRunId: "scan",
    fileHash: "h",
    findings,
    analysisHistory: [],
    status,
  };
  if (lock) {
    r.lockedByRunId = lock.run;
    r.lockedAt = new Date(Date.now() - lock.ageMs).toISOString();
  }
  writeFileRecord(r);
  return r;
}

describe("partitionFiles skips files another run is still working on", () => {
  it("leaves out files locked by a running sandbox worker, even past the processor's 1h cutoff", () => {
    meta("run-live", "running");
    meta("run-done", "done");
    rec("pending.ts", "pending");
    rec("error.ts", "error");
    rec("live-recent.ts", "processing", { run: "run-live", ageMs: 5 * 60_000 });
    rec("live-90min.ts", "processing", { run: "run-live", ageMs: 90 * 60_000 });
    rec("done-owner.ts", "processing", { run: "run-done", ageMs: 5 * 60_000 });
    rec("missing-owner.ts", "processing", { run: "run-gone", ageMs: 5 * 60_000 });
    rec("ancient.ts", "processing", { run: "run-live", ageMs: 7 * 60 * 60_000 });

    const { partitions } = partitionFiles(P, 1, { command: "process" });
    expect(partitions.flat().sort()).toEqual(
      ["ancient.ts", "done-owner.ts", "error.ts", "missing-owner.ts", "pending.ts"].sort(),
    );
  });

  it("applies to --reinvestigate waves too", () => {
    meta("run-live", "running");
    rec("a.ts", "analyzed");
    rec("b.ts", "processing", { run: "run-live", ageMs: 60_000 });
    const { partitions } = partitionFiles(P, 1, { command: "process", reinvestigate: 7 });
    expect(partitions.flat()).toEqual(["a.ts"]);
  });

  it("ignores a lock timestamp far in the future", () => {
    meta("run-live", "running");
    const r = rec("future.ts", "processing", { run: "run-live", ageMs: -60 * 60_000 });
    expect(hasLiveLock(P, r)).toBe(false);
    const skewed = rec("skewed.ts", "processing", { run: "run-live", ageMs: -60_000 });
    expect(hasLiveLock(P, skewed)).toBe(true);
  });

  it("counts every record for scan, which doesn't claim files", () => {
    meta("run-live", "running");
    rec("a.ts", "analyzed");
    rec("b.ts", "processing", { run: "run-live", ageMs: 60_000 });
    expect(partitionFiles(P, 1, { command: "scan" }).totalFiles).toBe(2);
  });

  it("treats a dead local PID as reclaimable", () => {
    // A PID above the kernel's limit can't exist.
    meta("run-local", "running", os.hostname(), 2 ** 22 + 12345);
    const r = rec("c.ts", "processing", { run: "run-local", ageMs: 60_000 });
    expect(hasLiveLock(P, r)).toBe(false);
  });
});

describe("partitionFiles for revalidate skips files other active revalidations hold", () => {
  beforeEach(() => {
    for (const f of ["held.ts", "free.ts", "stale.ts"]) {
      rec(f, "analyzed", undefined, [
        {
          severity: "HIGH",
          category: "dead-code",
          title: "t",
          description: "d",
          lineNumbers: [1],
          recommendation: "r",
          confidence: "high",
        },
      ]);
    }
    const state = (runId: string, launchedAt: string, files: string[]) =>
      fs.writeFileSync(
        path.join(root.path, P, "sandbox-runs", `${runId}.json`),
        JSON.stringify({
          runId,
          projectId: P,
          command: "revalidate",
          launchedAt,
          sandboxes: [{ sandboxId: "s", cmdId: "c", index: 0, manifest: files }],
        }),
      );
    state("sbx-live", new Date().toISOString(), ["held.ts"]);
    state("sbx-old", new Date(Date.now() - 7 * 60 * 60_000).toISOString(), ["stale.ts"]);
  });

  it("excludes held files, ignores stale states, and leaves process alone", () => {
    expect(partitionFiles(P, 1, { command: "revalidate" }).partitions.flat().sort()).toEqual([
      "free.ts",
      "stale.ts",
    ]);
    expect(
      partitionFiles(P, 1, { command: "process", reinvestigate: true }).partitions.flat().sort(),
    ).toEqual(["free.ts", "held.ts", "stale.ts"]);
  });
});

describe("partitionFiles respects files other process runs have assigned", () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60_000).toISOString();

  beforeEach(() => {
    for (const f of ["free.ts", "reserved.ts", "late.ts", "expired.ts", "reval.ts"]) {
      rec(f, "pending");
    }
    const write = (runId: string, body: Record<string, unknown>) =>
      fs.writeFileSync(
        path.join(root.path, P, "sandbox-runs", `${runId}.json`),
        JSON.stringify({ runId, projectId: P, sandboxes: [], ...body }),
      );
    // Still bootstrapping: nothing dispatched, so no locks exist yet.
    write("sbx-ramp", {
      command: "process",
      launchedAt: new Date().toISOString(),
      reserved: [{ index: 0, manifest: ["reserved.ts"] }],
    });
    // Launched long ago, but this worker was dispatched late in a slow ramp.
    write("sbx-slow", {
      command: "process",
      launchedAt: hoursAgo(7),
      sandboxes: [
        {
          sandboxId: "s1",
          cmdId: "c1",
          index: 0,
          manifest: ["late.ts"],
          dispatchedAt: hoursAgo(1),
        },
        {
          sandboxId: "s2",
          cmdId: "c2",
          index: 1,
          manifest: ["expired.ts"],
          dispatchedAt: hoursAgo(7),
        },
      ],
      reserved: [{ index: 2, manifest: ["expired.ts"] }],
    });
    write("sbx-reval", {
      command: "revalidate",
      launchedAt: new Date().toISOString(),
      sandboxes: [{ sandboxId: "s3", cmdId: "c3", index: 0, manifest: ["reval.ts"] }],
    });
  });

  it("skips reserved and recently dispatched files, but not expired ones or other commands'", () => {
    expect(partitionFiles(P, 1, { command: "process" }).partitions.flat().sort()).toEqual([
      "expired.ts",
      "free.ts",
      "reval.ts",
    ]);
  });
});
