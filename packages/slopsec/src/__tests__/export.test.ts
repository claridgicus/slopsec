import { describe, expect, it, vi } from "vitest";
import { exportCommand, makeGithubLink } from "../commands/export.js";
import { analysis, finding, useDataRoot, verdict, writeProject, writeRecord } from "./data-root.js";

type Exported = {
  title: string;
  metadata: { runId: string; discoveredAt: string };
};

async function exportJson(opts: Parameters<typeof exportCommand>[0] = {}): Promise<Exported[]> {
  let stdout = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += chunk;
    return true;
  });
  vi.spyOn(console, "log").mockImplementation((line = "") => {
    stdout += `${line}\n`;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await exportCommand(opts);
  } finally {
    vi.restoreAllMocks();
  }
  return JSON.parse(stdout);
}

describe("export", () => {
  it("prints only JSON to stdout", async () => {
    const root = useDataRoot();
    writeProject(root, "app");
    expect(await exportJson()).toEqual([]);
    writeRecord("app", { findings: [finding("One")], analysisHistory: [analysis("r1")] });
    expect((await exportJson()).map((f) => f.title)).toEqual(["[HIGH] One"]);
  });

  it("includes every goal of a base project id", async () => {
    const root = useDataRoot();
    for (const id of ["app--slop", "app--dead", "app2--slop"]) {
      writeProject(root, id);
      writeRecord(id, { findings: [finding(id)], analysisHistory: [analysis("r1")] });
    }
    const titles = async (projectId: string) =>
      (await exportJson({ projectId })).map((f) => f.title).sort();
    expect(await titles("app")).toEqual(["[HIGH] app--dead", "[HIGH] app--slop"]);
    expect(await titles("app,app--slop")).toEqual(["[HIGH] app--dead", "[HIGH] app--slop"]);
    expect(await titles("app--slop")).toEqual(["[HIGH] app--slop"]);
  });

  it("matches a finding to the run that produced it, across a revalidation", async () => {
    const root = useDataRoot();
    writeProject(root, "app");
    writeRecord("app", {
      findings: [
        finding("First", { producedByRunId: "r1", revalidation: verdict("true-positive") }),
        finding("Second", { producedByRunId: "r2" }),
      ],
      analysisHistory: [
        analysis("r1", { findingCount: 1, agentType: "codex" }),
        analysis("v1", { findingCount: 1, agentType: "pi", phase: "revalidate" }),
        analysis("r2", { findingCount: 1, agentType: "claude-agent-sdk", reinvestigateMarker: 2 }),
        analysis("v2", { investigatedAt: "2027-01-09T00:00:00Z", phase: "revalidate" }),
      ],
    });

    const claude = await exportJson({ onlyAgent: "claude" });
    expect(claude.map((f) => f.title)).toEqual(["[HIGH] Second"]);
    expect(claude[0].metadata).toMatchObject({
      runId: "r2",
      discoveredAt: "2027-01-01T00:00:00Z",
    });
    expect((await exportJson({ onlyMarker: 2 })).map((f) => f.title)).toEqual(["[HIGH] Second"]);
    expect(await exportJson({ onlyAgent: "pi" })).toEqual([]);
  });
});

describe("makeGithubLink", () => {
  it("handles branches with slashes, missing branches and missing lines", () => {
    expect(makeGithubLink("https://github.com/o/r/blob/feat/x", "a.ts", [3, 9])).toBe(
      "https://github.com/o/r/blob/feat/x/a.ts#L3-L9",
    );
    expect(makeGithubLink("https://github.com/o/r/", "a.ts", [])).toBe(
      "https://github.com/o/r/blob/main/a.ts",
    );
  });
});
