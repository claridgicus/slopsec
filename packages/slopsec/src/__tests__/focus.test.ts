import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  dataDir,
  loadAllFileRecords,
  readProjectConfig,
  setLoadedConfig,
  writeFileRecord,
} from "@slopsec/core";
import { FOCUSES } from "@slopsec/processor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enrichCommand } from "../commands/enrich.js";
import { processCommand } from "../commands/process.js";
import { reportCommand } from "../commands/report.js";
import { scanCommand } from "../commands/scan.js";
import {
  filesForFocus,
  readFocusedProject,
  resolveFocus,
  resolveFocuses,
  resolveScannedFocuses,
} from "../focus.js";

let tmp: string;
let root: string;

function write(rel: string, content = "x\n") {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-focus-"));
  root = path.join(tmp, "repo");
  vi.stubEnv("SLOPSEC_DATA_ROOT", path.join(tmp, "data"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  setLoadedConfig({ projects: [{ id: "app", root }] }, path.join(tmp, "slopsec.config.ts"));
  for (const f of [
    "src/a.ts",
    "src/a.test.ts",
    "node_modules/x/i.ts",
    ".deepsec/config.ts",
    ".github/workflows/ci.yml",
    ".backlog/issues/1.json",
    "CLAUDE.md",
    ".env.local",
    "package.json",
  ])
    write(`repo/${f}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setLoadedConfig({ projects: [] });
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("resolveFocus", () => {
  it("needs a focus from the flag or the config", () => {
    expect(() => resolveFocuses("app", undefined)).toThrow(/--focus <name>.*[\s\S]*slop/);
    setLoadedConfig({ projects: [], defaultFocus: "slop, ci-speed" });
    expect(resolveFocuses("app", undefined).map((f) => f.projectId)).toEqual([
      "app--slop",
      "app--ci-speed",
    ]);
    expect(resolveFocuses("app", "backlog").map((f) => f.focus)).toEqual(["backlog"]);
  });

  it("expands all, drops repeats, and rejects unknown names", () => {
    expect(resolveFocuses("app", "all")).toHaveLength(Object.keys(FOCUSES).length);
    expect(resolveFocuses("app", "slop,slop")).toHaveLength(1);
    expect(() => resolveFocuses("app", "slop,nope")).toThrow(/Unknown focus "nope"/);
    expect(() => resolveFocus("app", "slop,ci-speed")).toThrow(/takes one focus/);
  });

  it("explains that a focus must be scanned first", () => {
    expect(() => readFocusedProject(resolveFocus("app", "slop"))).toThrow(
      /slopsec scan --project-id app --focus slop/,
    );
  });
});

describe("process", () => {
  it("rejects more than one file source", async () => {
    await expect(processCommand({ diff: "HEAD", files: "x.ts" })).rejects.toThrow(/Conflicting/);
  });
});

describe("scan --focus", () => {
  it("queues the focus's files in their own namespace", async () => {
    write("data/app/INFO.md", "base info");
    await scanCommand({ projectId: "app", focus: "useless-tests" });

    const records = loadAllFileRecords("app--useless-tests");
    expect(records.map((r) => r.filePath)).toEqual(["src/a.test.ts"]);
    expect(records[0]).toMatchObject({ status: "pending" });
    expect(readProjectConfig("app--useless-tests").focus).toBe("useless-tests");
    expect(fs.existsSync(path.join(dataDir("app"), "files"))).toBe(false);

    // The namespace id works alone, and rescanning keeps edited context.
    write("data/app--useless-tests/INFO.md", "timings");
    await scanCommand({ projectId: "app--useless-tests" });
    expect(fs.readFileSync(path.join(dataDir("app--useless-tests"), "INFO.md"), "utf-8")).toBe(
      "timings",
    );
    expect(() => resolveFocus("app--useless-tests", "slop")).toThrow(/holds results for focus/);
  });

  it("queues several focuses and, for all, skips the ones with no files", async () => {
    fs.rmSync(path.join(root, ".backlog"), { recursive: true });
    await scanCommand({ projectId: "app", focus: "all" });
    expect(fs.existsSync(dataDir("app--backlog"))).toBe(false);
    expect(loadAllFileRecords("app--slop")).toHaveLength(2);
    expect(loadAllFileRecords("app--ci-speed")).toHaveLength(2);

    const scanned = resolveScannedFocuses("app", "all").map((f) => f.focus);
    expect(scanned).toHaveLength(Object.keys(FOCUSES).length - 1);
    expect(() => resolveScannedFocuses("app", "slop,backlog")).toThrow(/has not been scanned/);
  });

  it("titles reports with the focus label", async () => {
    await scanCommand({ projectId: "app", focus: "ci-speed" });
    for (const r of loadAllFileRecords("app--ci-speed")) {
      writeFileRecord({ ...r, status: "analyzed" });
    }
    await reportCommand({ projectId: "app", focus: "ci-speed" });
    const md = fs.readFileSync(path.join(dataDir("app--ci-speed"), "reports/report.md"), "utf-8");
    expect(md).toMatch(/^# CI WIN\n/);
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("CI WIN — app--ci-speed");
  });

  it("honors the project's ignorePaths on a focus's first scan", async () => {
    write("data/app/config.json", JSON.stringify({ ignorePaths: ["**/*.test.ts"] }));
    await scanCommand({ projectId: "app", focus: "slop" });
    expect(loadAllFileRecords("app--slop").map((r) => r.filePath)).toEqual(["src/a.ts"]);
  });

  it("enriches the findings of the chosen focus", async () => {
    await scanCommand({ projectId: "app", focus: "ci-speed,slop" });
    for (const id of ["app--ci-speed", "app--slop"]) {
      for (const r of loadAllFileRecords(id)) {
        const finding = {
          severity: "HIGH" as const,
          category: "c",
          title: "t",
          description: "d",
          lineNumbers: [1],
          recommendation: "r",
          confidence: "high" as const,
        };
        writeFileRecord({ ...r, status: "analyzed", findings: [finding] });
      }
    }
    await enrichCommand({ projectId: "app", focus: "ci-speed" });
    expect(loadAllFileRecords("app--ci-speed").every((r) => r.gitInfo)).toBe(true);
    expect(loadAllFileRecords("app--slop").some((r) => r.gitInfo)).toBe(false);
  });

  it("honors ignorePaths and never queues env files or dependencies", async () => {
    setLoadedConfig({
      projects: [],
      focuses: { everything: { ...FOCUSES.slop, files: { include: ["**/*"] } } },
    });
    write("data/app--everything/config.json", JSON.stringify({ ignorePaths: ["src/**"] }));
    expect(await filesForFocus(resolveFocus("app", "everything"), root)).toEqual([
      ".backlog/issues/1.json",
      ".github/workflows/ci.yml",
      "CLAUDE.md",
      "package.json",
    ]);
  });

  it.each([
    ["ci-speed", [".github/workflows/ci.yml", "package.json"]],
    ["agent-evals", ["CLAUDE.md"]],
    ["backlog", [".backlog/issues/1.json"]],
    ["cost-and-perf", ["src/a.ts"]],
    ["slop", ["src/a.test.ts", "src/a.ts"]],
    ["compute-wins", [".github/workflows/ci.yml", "CLAUDE.md", "package.json", "src/a.ts"]],
    ["tool-call-wins", ["CLAUDE.md", "package.json"]],
    ["monorepo", ["package.json", "src/a.ts"]],
  ])("%s covers the expected files", async (focus, expected) => {
    expect(await filesForFocus(resolveFocus("app", focus), root)).toEqual(expected);
  });
});
