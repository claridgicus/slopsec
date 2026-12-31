import { type FileRecord, type FocusDefinition, setLoadedConfig } from "@slopsec/core";
import { afterEach, describe, expect, it } from "vitest";
import { buildInvestigatePrompt, buildRevalidatePrompt } from "../agents/shared.js";
import { renderFocusPrompt } from "../prompt/focus-prompts.js";
import { FOCUSES, getFocus, listFocuses } from "../prompt/focuses.js";

const record = (): FileRecord => ({
  filePath: "src/a.ts",
  projectId: "p",
  lastScannedAt: "",
  lastScannedRunId: "",
  fileHash: "",
  analysisHistory: [],
  status: "pending",
  findings: [
    {
      severity: "HIGH",
      category: "x",
      title: "T",
      description: "D",
      lineNumbers: [1],
      recommendation: "R",
      confidence: "high",
    },
  ],
});

const investigate = (focus: FocusDefinition) =>
  buildInvestigatePrompt({
    promptTemplate: renderFocusPrompt(focus),
    projectInfo: "PROJECT INFO",
    batch: [record()],
    focus,
  });

const revalidate = (focus: FocusDefinition) =>
  buildRevalidatePrompt({
    batch: [record()],
    projectRoot: "/nonexistent",
    projectInfo: "",
    force: false,
    focus,
  }).prompt;

afterEach(() => setLoadedConfig({ projects: [] }));

describe.each(Object.entries(FOCUSES))("focus %s", (_name, focus) => {
  it("states the goal and forbids changes", () => {
    const prompt = investigate(focus);
    expect(prompt).toContain(focus.role);
    expect(prompt).toContain(focus.label);
    expect(prompt).toContain("open or merge pull requests");
    expect(prompt).toContain("PROJECT INFO");
    expect(prompt).toContain("- **src/a.ts**");
    expect(prompt).not.toMatch(/security researcher|Threat highlights|vulnerabilit|attacker/i);
    expect(prompt).not.toContain("undefined");
  });

  it("offers its own severities and says what each one means", () => {
    expect(investigate(focus)).toContain(`"${Object.keys(focus.severities).join("|")}"`);
    for (const meaning of Object.values(focus.severities)) {
      expect(investigate(focus)).toContain(meaning);
    }
  });

  it("revalidates against its own criteria and keeps the ID contract", () => {
    const prompt = revalidate(focus);
    expect(prompt).toContain(focus.disprove);
    expect(prompt).toContain('- F1 — "T"');
    expect(prompt).not.toMatch(/security researcher|exploitable|attacker/i);
  });
});

describe("focus lookup", () => {
  it("lets config add and replace focuses", () => {
    const custom = { ...FOCUSES.slop, label: "MINE" };
    setLoadedConfig({ projects: [], focuses: { slop: custom, a11y: custom } });
    expect(getFocus("slop").label).toBe("MINE");
    expect(Object.keys(listFocuses())).toContain("a11y");
  });

  it("rejects unknown names, including inherited properties", () => {
    expect(() => getFocus("nope")).toThrow(/Available: compute-wins/);
    expect(() => getFocus("constructor")).toThrow(/Unknown focus/);
  });
});
