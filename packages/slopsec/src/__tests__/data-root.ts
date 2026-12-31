import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type FileRecord, type Finding, writeFileRecord } from "@slopsec/core";
import { onTestFinished, vi } from "vitest";

/** Point slopsec at an empty data root for one test. */
export function useDataRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-data-"));
  vi.stubEnv("SLOPSEC_DATA_ROOT", root);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

export function writeProject(root: string, projectId: string, fields: object = {}): void {
  fs.mkdirSync(path.join(root, projectId), { recursive: true });
  fs.writeFileSync(
    path.join(root, projectId, "project.json"),
    JSON.stringify({ projectId, rootPath: root, createdAt: "2027-01-01T00:00:00Z", ...fields }),
  );
}

export function finding(title: string, fields: Partial<Finding> = {}): Finding {
  return {
    severity: "HIGH",
    category: "slow-test",
    title,
    description: "d",
    lineNumbers: [1],
    recommendation: "r",
    confidence: "high",
    ...fields,
  };
}

export function verdict(value: NonNullable<Finding["revalidation"]>["verdict"]) {
  return {
    verdict: value,
    reasoning: "because",
    revalidatedAt: "2027-01-02T00:00:00Z",
    runId: "reval",
    model: "m",
  };
}

export function analysis(
  runId: string,
  fields: Partial<FileRecord["analysisHistory"][number]> = {},
): FileRecord["analysisHistory"][number] {
  return {
    runId,
    investigatedAt: "2027-01-01T00:00:00Z",
    durationMs: 1,
    agentType: "codex",
    model: "m",
    modelConfig: {},
    findingCount: 0,
    ...fields,
  };
}

export function writeRecord(projectId: string, fields: Partial<FileRecord> = {}): void {
  writeFileRecord({
    filePath: "src/a.ts",
    projectId,
    lastScannedAt: "2027-01-01T00:00:00Z",
    lastScannedRunId: "scan",
    fileHash: "x",
    findings: [],
    analysisHistory: [],
    status: "analyzed",
    ...fields,
  });
}
