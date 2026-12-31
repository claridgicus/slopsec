import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLoadedConfig } from "../config.js";
import { fileRecordPath, projectConfigPath } from "../paths.js";
import {
  acquireProcessLock,
  createRunMeta,
  ensureProject,
  generateRunId,
  isPidAlive,
  loadAllFileRecords,
  readFileRecord,
  readProjectConfig,
} from "../run.js";

describe("generateRunId", () => {
  it("returns a string with timestamp and suffix", () => {
    const id = generateRunId();
    expect(id).toMatch(/^\d{14}-[a-f0-9]{16}$/);
  });

  it("generates unique IDs", () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateRunId()));
    expect(ids.size).toBe(20);
  });
});

describe("createRunMeta", () => {
  it("uses a supplied run ID and rejects malformed ones", () => {
    const base = { projectId: "p", rootPath: "/tmp", type: "process" as const };
    expect(createRunMeta({ ...base, runId: "20261122000000-0123456789abcdef" }).runId).toBe(
      "20261122000000-0123456789abcdef",
    );
    expect(() => createRunMeta({ ...base, runId: "../escape" })).toThrow(/Invalid run ID/);
  });

  it("creates a scan RunMeta", () => {
    const meta = createRunMeta({
      projectId: "test-project",
      rootPath: "/tmp/test",
      type: "scan",
      scannerConfig: { source: "focus:slop", fileCount: 2 },
    });

    expect(meta.projectId).toBe("test-project");
    expect(meta.type).toBe("scan");
    expect(meta.phase).toBe("running");
    expect(meta.scannerConfig).toEqual({ source: "focus:slop", fileCount: 2 });
    expect(meta.stats).toEqual({});
    expect(meta.runId).toMatch(/^\d{14}-[a-f0-9]{16}$/);
  });

  it("creates a process RunMeta", () => {
    const meta = createRunMeta({
      projectId: "test",
      rootPath: "/tmp",
      type: "process",
      processorConfig: {
        agentType: "claude-agent-sdk",
        model: "claude-opus-4-6",
        modelConfig: {},
      },
    });

    expect(meta.type).toBe("process");
    expect(meta.processorConfig?.agentType).toBe("claude-agent-sdk");
  });

  it("captures pid and hostname for crash recovery", () => {
    const meta = createRunMeta({
      projectId: "test",
      rootPath: "/tmp",
      type: "process",
    });
    expect(meta.pid).toBe(process.pid);
    expect(meta.hostname).toBe(os.hostname());
  });
});

describe("isPidAlive", () => {
  it("returns true for the current process", () => {
    expect(isPidAlive(process.pid)).toBe(true);
  });

  it("returns false for a PID that does not exist", () => {
    // PID 0x7fffffff is well outside the kernel's pid_max on every
    // platform we run on, so the kernel can't possibly be tracking a
    // live process at that number — process.kill(pid, 0) gives ESRCH.
    expect(isPidAlive(0x7fffffff)).toBe(false);
  });
});

describe("readFileRecord / loadAllFileRecords — per-finding salvage", () => {
  const projectId = "salvage-test";
  let tmp: string;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  const validFinding = {
    severity: "HIGH",
    category: "slow-test",
    title: "Valid finding",
    description: "d",
    lineNumbers: [1],
    recommendation: "r",
    confidence: "high",
  };

  function writeRawRecord(filePath: string, findings: unknown[], extra: object = {}): void {
    const p = fileRecordPath(projectId, filePath);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(
      p,
      JSON.stringify({
        filePath,
        projectId,
        lastScannedAt: "2026-04-01T14:30:52.000Z",
        lastScannedRunId: "run1",
        fileHash: "abc",
        findings,
        analysisHistory: [],
        status: "analyzed",
        ...extra,
      }),
    );
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-salvage-"));
    vi.stubEnv("SLOPSEC_DATA_ROOT", tmp);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("keeps valid findings when a sibling finding is malformed, and warns", () => {
    // Regression: one malformed field in one finding used to fail the
    // whole record's parse inside a silent catch — the file's valid
    // findings vanished with no error (148 findings across one observed
    // 12-run comparison).
    writeRawRecord("src/a.ts", [
      validFinding,
      { ...validFinding, title: "Bad", severity: "INFORMATIONAL" },
    ]);

    const rec = readFileRecord(projectId, "src/a.ts");

    expect(rec?.findings.map((f) => f.title)).toEqual(["Valid finding"]);
    expect(warnSpy.mock.calls.join("\n")).toContain("malformed finding");
  });

  it("returns null and warns when the record envelope is invalid", () => {
    writeRawRecord("src/a.ts", [validFinding], { status: "nope" });
    expect(readFileRecord(projectId, "src/a.ts")).toBeNull();
    expect(warnSpy.mock.calls.join("\n")).toContain("invalid file record");
  });

  it("returns null and warns on unparseable JSON", () => {
    const p = fileRecordPath(projectId, "src/a.ts");
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, "{not json");
    expect(readFileRecord(projectId, "src/a.ts")).toBeNull();
    expect(warnSpy.mock.calls.join("\n")).toContain("unreadable file record");
  });

  it("loadAllFileRecords salvages per finding instead of skipping the file", () => {
    writeRawRecord("src/a.ts", [
      validFinding,
      { ...validFinding, title: "Bad", lineNumbers: ["1"] },
    ]);
    writeRawRecord("src/b.ts", [validFinding]);

    const records = loadAllFileRecords(projectId);

    expect(records).toHaveLength(2);
    const a = records.find((r) => r.filePath === "src/a.ts");
    expect(a?.findings.map((f) => f.title)).toEqual(["Valid finding"]);
    expect(warnSpy.mock.calls.join("\n")).toContain("malformed finding");
  });
});

describe("project registration and lock", () => {
  let tmp: string;
  let root: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-ensure-project-"));
    root = path.join(tmp, "project");
    fs.mkdirSync(root);
    vi.stubEnv("SLOPSEC_DATA_ROOT", path.join(tmp, "data"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLoadedConfig({ projects: [] });
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function initRepo(remote: string): void {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
    git("remote", "add", "origin", remote);
  }

  function store(fields: object): void {
    const file = projectConfigPath("app");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const base = { projectId: "app", rootPath: root, createdAt: "2026-01-01T00:00:00.000Z" };
    fs.writeFileSync(file, JSON.stringify({ ...base, ...fields }));
  }

  it("repairs a truncated generated project registration atomically", () => {
    const configDir = path.join(tmp, "data", "test-project");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "project.json"), '{"projectId":');

    const project = ensureProject("test-project", root);
    expect(project.rootPath).toBe(path.resolve(root));
    expect(JSON.parse(fs.readFileSync(path.join(configDir, "project.json"), "utf8"))).toMatchObject(
      { projectId: "test-project", rootPath: path.resolve(root) },
    );
    expect(fs.readdirSync(configDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not print git errors for non-git roots", () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const project = ensureProject("test-project", root);
    expect(project.githubUrl).toBeUndefined();
    expect(writeSpy.mock.calls.join("")).not.toContain("fatal: not a git repository");
  });

  it.each([
    ["https://github.com/o/r.git", "https://github.com/o/r/blob/main"],
    ["https://x-access-token:SECRET@github.com/o/r.git", "https://github.com/o/r/blob/main"],
    ["git@github.com:o/r.js.git", "https://github.com/o/r.js/blob/main"],
    ["ssh://git@github.com:22/o/r", "https://github.com/o/r/blob/main"],
    ["https://SECRET@gitlab.com/o/github.com.git", undefined],
  ])("detects a web link from %s", (remote, expected) => {
    initRepo(remote);
    expect(ensureProject("app", root).githubUrl).toBe(expected);
    expect(fs.readFileSync(projectConfigPath("app"), "utf8")).not.toContain("SECRET");
  });

  it("scrubs a stored credential on read and from disk", () => {
    store({ githubUrl: "https://x-access-token:SECRET@github.com/o/r/blob/dev" });
    expect(readProjectConfig("app").githubUrl).toBe("https://github.com/o/r/blob/dev");
    ensureProject("app", root);
    expect(fs.readFileSync(projectConfigPath("app"), "utf8")).not.toContain("SECRET");
    expect(readProjectConfig("app").githubUrl).toBe("https://github.com/o/r/blob/dev");
  });

  it("prefers the declared githubUrl, for the project and its focuses", () => {
    initRepo("git@github.com:o/r.git");
    store({ githubUrl: "https://github.com/old/r/blob/main" });
    const githubUrl = "https://github.com/declared/r/blob/main";
    setLoadedConfig({ projects: [{ id: "app", root, githubUrl }] });
    expect(readProjectConfig("app").githubUrl).toBe(githubUrl);
    expect(ensureProject("app--slop", root, "slop").githubUrl).toBe(githubUrl);
  });

  it("reports a stale lock it can't remove instead of spinning", async () => {
    const lockDir = path.join(tmp, "data", "app", ".process.lock");
    fs.mkdirSync(lockDir, { recursive: true });
    fs.utimesSync(lockDir, 0, 0);
    vi.spyOn(fs, "rmSync").mockImplementationOnce(() => {
      throw new Error("EACCES: permission denied");
    });
    await expect(acquireProcessLock("app", "run")).rejects.toThrow(/EACCES/);
    (await acquireProcessLock("app", "run"))();
    expect(fs.existsSync(lockDir)).toBe(false);
  });
});
