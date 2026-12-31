import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type FileRecord, listRuns, loadAllFileRecords, writeFileRecord } from "@slopsec/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: queryMock }));

import { RunPool } from "../run-pool.js";
import { triage } from "../triage.js";

const projectId = "app--slop";
let tmp: string;

function seed(filePath: string, titles: string[]) {
  writeFileRecord({
    filePath,
    projectId,
    lastScannedAt: "2026-01-01T00:00:00Z",
    lastScannedRunId: "scan",
    fileHash: "hash",
    findings: titles.map((title) => ({
      severity: "HIGH",
      category: "dead-code",
      title,
      description: "d",
      lineNumbers: [1],
      recommendation: "r",
      confidence: "high",
    })),
    analysisHistory: [],
    status: "analyzed",
  });
}

function records(): Record<string, FileRecord> {
  return Object.fromEntries(loadAllFileRecords(projectId).map((r) => [r.filePath, r]));
}

const verdict = (findingId: string | undefined, priority: string) => ({
  findingId,
  priority,
  changeRisk: "low",
  win: "large",
  reasoning: `because ${priority}`,
});

/** Reply with one SDK result message. */
function reply(message: Record<string, unknown>) {
  queryMock.mockImplementation(async function* () {
    yield { type: "result", subtype: "success", is_error: false, ...message };
  });
}

function run(onProgress?: (message: string) => void) {
  return triage({ projectId, pool: new RunPool({ concurrency: 1 }), model: "stub", onProgress });
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-triage-"));
  vi.stubEnv("SLOPSEC_DATA_ROOT", tmp);
  fs.mkdirSync(path.join(tmp, projectId), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, projectId, "project.json"),
    JSON.stringify({ projectId, rootPath: tmp, createdAt: "2026-01-01", focus: "slop" }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  queryMock.mockReset();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("triage", () => {
  it("matches verdicts by finding ID when two findings share a title", async () => {
    seed("a.ts", ["same title"]);
    seed("b.ts", ["same title"]);
    const { "a.ts": a, "b.ts": b } = records();
    const verdicts = [
      verdict(b.findings[0].findingId, "P1"),
      verdict(a.findings[0].findingId, "P0"),
      verdict(a.findings[0].findingId, "skip"), // a repeat is ignored
    ];
    reply({ result: `\`\`\`json\n${JSON.stringify(verdicts)}\n\`\`\`` });

    const progress: string[] = [];
    expect(await run((m) => progress.push(m))).toEqual({ triaged: 2, untriaged: 0 });
    expect(progress.at(-1)).toBe("Triage complete: 2 findings — P0:1 P1:1 P2:0 skip:0");

    expect(queryMock.mock.calls[0][0].prompt).toContain(a.findings[0].findingId);
    expect(records()["a.ts"].findings[0].triage?.priority).toBe("P0");
    expect(records()["b.ts"].findings[0].triage?.priority).toBe("P1");
  });

  it("keeps a finding whose verdict is invalid and leaves it for the next run", async () => {
    seed("a.ts", ["one", "two", "three"]);
    const [one, two, three] = records()["a.ts"].findings;
    reply({
      result: JSON.stringify([
        verdict(one.findingId, "p1"),
        { ...verdict(two.findingId, "P2"), win: undefined },
        verdict(three.findingId, "P2"),
        null,
        { findingId: 7 },
      ]),
    });

    expect(await run()).toEqual({ triaged: 1, untriaged: 2 });

    const after = records()["a.ts"].findings;
    expect(after.map((f) => [f.title, f.triage?.priority])).toEqual([
      ["one", undefined],
      ["two", undefined],
      ["three", "P2"],
    ]);
  });

  it.each([
    ["an error result", { subtype: "error_during_execution", errors: ["boom"] }, "boom"],
    ["an API error", { is_error: true, result: "Credit balance is too low" }, "Credit balance"],
    ["empty output", { result: "" }, "wasn't a parseable JSON array"],
  ])("reports %s as a failed batch", async (_, message, reason) => {
    seed("a.ts", ["one"]);
    reply(message);
    const progress: string[] = [];

    expect(await run((m) => progress.push(m))).toEqual({ triaged: 0, untriaged: 1 });

    expect(progress.at(-2)).toContain("Batch 1/1 failed");
    expect(progress.at(-2)).toContain(reason);
    expect(progress.at(-1)).toContain("Triage incomplete");
    expect(listRuns(projectId)[0].phase).toBe("error");
  });
});
