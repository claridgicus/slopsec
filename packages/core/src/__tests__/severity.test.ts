import { describe, expect, it } from "vitest";
import { findingSchema } from "../schemas.js";

const finding = {
  severity: "MEDIUM",
  category: "duplicate-code",
  title: "Two cache helpers do the same thing",
  description: "Both wrap the same client",
  lineNumbers: [100, 105],
  recommendation: "Keep one",
  confidence: "medium",
};

describe("finding severity", () => {
  it.each(["HIGH", "MEDIUM", "LOW"])("accepts %s", (severity) => {
    expect(findingSchema.parse({ ...finding, severity }).severity).toBe(severity);
  });

  it.each(["", "CRITICAL", "BUG", "high"])("rejects %j", (severity) => {
    expect(() => findingSchema.parse({ ...finding, severity })).toThrow();
  });
});

describe("finding verdicts", () => {
  it("accepts triage, and revalidation with an adjusted severity", () => {
    const full = {
      ...finding,
      triage: {
        priority: "P1",
        changeRisk: "low",
        win: "medium",
        reasoning: "One helper has no callers",
        triagedAt: "2026-04-01T12:00:00Z",
        model: "claude-sonnet-5-6",
      },
      revalidation: {
        verdict: "true-positive",
        reasoning: "Confirmed: the bodies are identical",
        adjustedSeverity: "LOW",
        revalidatedAt: "2026-04-01T13:00:00Z",
        runId: "run2",
        model: "claude-opus-5-6",
      },
    };
    expect(findingSchema.parse(full)).toEqual(full);
  });
});
