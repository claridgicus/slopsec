import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FileRecord } from "@slopsec/core";

export interface Fixture {
  targetRoot: string;
  projectId: string;
  dataRoot: string;
  readRecord: (relPath: string) => FileRecord;
  writeRecord: (rec: FileRecord) => void;
}

/** A project on disk with its own data root, which SLOPSEC_DATA_ROOT points at. */
export function setupProject({ files = [] }: { files?: string[] } = {}): Fixture {
  const projectId = "test-proj";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-proc-"));
  const targetRoot = path.join(tmp, "target");
  const dataRoot = path.join(tmp, "data");
  fs.mkdirSync(targetRoot, { recursive: true });
  fs.mkdirSync(path.join(dataRoot, projectId, "files"), { recursive: true });

  for (const f of files) {
    const abs = path.join(targetRoot, f);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, "// test file\n");
  }

  fs.writeFileSync(
    path.join(dataRoot, projectId, "project.json"),
    JSON.stringify({
      projectId,
      rootPath: targetRoot,
      createdAt: new Date().toISOString(),
      focus: "slop",
    }),
  );

  process.env.SLOPSEC_DATA_ROOT = dataRoot;

  const recordPath = (relPath: string) =>
    path.join(dataRoot, projectId, "files", `${relPath}.json`);
  const readRecord = (relPath: string): FileRecord =>
    JSON.parse(fs.readFileSync(recordPath(relPath), "utf-8"));
  const writeRecord = (rec: FileRecord): void => {
    const p = recordPath(rec.filePath);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(rec));
  };

  return { targetRoot, projectId, dataRoot, readRecord, writeRecord };
}

export function pendingRecord(projectId: string, filePath: string): FileRecord {
  return {
    filePath,
    projectId,
    lastScannedAt: new Date().toISOString(),
    lastScannedRunId: "scan-fixture",
    fileHash: "fixture-hash",
    findings: [],
    analysisHistory: [],
    status: "pending",
  };
}
