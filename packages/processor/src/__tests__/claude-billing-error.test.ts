import type { FileRecord } from "@slopsec/core";
import { describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: queryMock }));

import { ClaudeAgentSdkPlugin } from "../agents/claude-agent-sdk.js";
import { QuotaExhaustedError } from "../agents/shared.js";
import { FOCUSES } from "../prompt/focuses.js";

const record: FileRecord = {
  filePath: "app.ts",
  projectId: "p",
  lastScannedAt: "",
  lastScannedRunId: "",
  fileHash: "",
  findings: [
    {
      severity: "HIGH",
      category: "dead-code",
      title: "t",
      description: "d",
      lineNumbers: [1],
      recommendation: "r",
      confidence: "high",
    },
  ],
  analysisHistory: [],
  status: "analyzed",
};

describe("ClaudeAgentSdkPlugin billing_error", () => {
  it.each(["investigate", "revalidate"] as const)("stops %s as a quota error", async (method) => {
    // No text that classifyQuotaError could match: only the SDK's own tag.
    queryMock.mockImplementation(async function* () {
      yield { type: "assistant", error: "billing_error", message: { content: [] } };
    });
    const params = {
      batch: [record],
      projectRoot: process.cwd(),
      promptTemplate: "",
      projectInfo: "",
      config: {},
      focus: FOCUSES.slop,
    };
    const drain = async () => {
      const run = new ClaudeAgentSdkPlugin()[method](params);
      while (!(await run.next()).done);
    };
    await expect(drain()).rejects.toMatchObject({
      constructor: QuotaExhaustedError,
      source: "anthropic-credits",
    });
    expect(queryMock).toHaveBeenCalledTimes(1);
    queryMock.mockReset();
  });
});
