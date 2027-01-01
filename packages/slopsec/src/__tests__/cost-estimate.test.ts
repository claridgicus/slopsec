import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileRecord } from "@slopsec/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costEstimateLines, estimateReviewCost } from "../setup/cost-estimate.js";

const files = (count: number) => Array.from({ length: count }, (_, i) => `src/${i}.ts`);
const OPUS = { model: "claude-opus-5-6", thinkingLevel: "medium" };
const PROXY = { mode: "proxy", provider: "cliproxy" } as const;

let workspaceDir: string;
beforeEach(() => {
  workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-estimate-"));
  vi.stubEnv("SLOPSEC_DATA_ROOT", path.join(workspaceDir, "data"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(workspaceDir, { recursive: true, force: true });
});

function reviewed(count: number, costUsd: number, run = OPUS) {
  for (const filePath of files(count)) {
    writeFileRecord({
      filePath,
      projectId: "app--slop",
      findings: [],
      status: "analyzed",
      lastScannedAt: "2027-01-01T00:00:00.000Z",
      lastScannedRunId: "20270101000000-aaaaaaaaaaaaaaaa",
      fileHash: "",
      analysisHistory: [
        {
          runId: "20270101000000-aaaaaaaaaaaaaaaa",
          investigatedAt: "2027-01-01T00:00:00.000Z",
          durationMs: 1,
          agentType: "claude-agent-sdk",
          model: run.model,
          modelConfig: { thinkingLevel: run.thinkingLevel },
          findingCount: 0,
          costUsd,
        },
      ],
    });
  }
}

const estimate = (options: Partial<Parameters<typeof estimateReviewCost>[0]> = {}) =>
  estimateReviewCost({
    projectId: "app",
    workspaceDir,
    goals: new Map([["slop", files(100)]]),
    ...OPUS,
    ...options,
  });

describe("review cost estimate", () => {
  it("adds up the goals and applies the limit to each one", () => {
    const goals = new Map([
      ["slop", files(100)],
      ["ci-speed", files(5)],
    ]);
    expect(estimate({ goals, limit: 10 })).toEqual({ files: 15, usd: 2.95 });
  });

  it("leaves out finished files and uses what they cost", () => {
    reviewed(40, 0.5);
    expect(estimate()).toEqual({ files: 60, usd: 30 });
  });

  it("ignores a short history", () => {
    reviewed(5, 9);
    expect(estimate()).toEqual({ files: 95, usd: 20.33 });
  });

  it("gives a reference instead of a guess for a model without measurements", () => {
    reviewed(40, 0.5);
    expect(estimate({ model: "gpt-6.3-astra" })).toEqual({
      files: 60,
      reference: { ...OPUS, usd: 12.84 },
    });
    expect(estimate({ thinkingLevel: "high" }).usd).toBeUndefined();
  });

  it("says who pays", () => {
    const text = (route: Parameters<typeof costEstimateLines>[1]["route"]) =>
      costEstimateLines({ files: 1200, usd: 256.8 }, { ...OPUS, route, maxCostUsd: 50 }).join("\n");
    expect(text(PROXY)).toContain("~$256.80");
    expect(text(PROXY)).toContain("1,200 file reviews");
    expect(text(PROXY)).toContain("your plan's limits");
    expect(text(PROXY)).toContain("stops at about $50.00");
    expect(text({ mode: "direct", provider: "anthropic" })).toContain(
      "Your anthropic account is billed",
    );
  });
});
