import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  defineConfig,
  type FileRecord,
  type OwnershipData,
  readFileRecord,
  setLoadedConfig,
  writeFileRecord,
} from "@slopsec/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enrich } from "../enrich.js";

const projectId = "app--slop";
let tmp: string;
let repo: string;

function git(args: string[], env: Record<string, string> = {}) {
  execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], {
    cwd: repo,
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
}

function seed(filePath: string, gitInfo?: FileRecord["gitInfo"]) {
  writeFileRecord({
    filePath,
    projectId,
    lastScannedAt: "2026-01-01T00:00:00Z",
    lastScannedRunId: "scan",
    fileHash: "hash",
    findings: [
      {
        severity: "HIGH",
        category: "dead-code",
        title: `finding in ${filePath}`,
        description: "d",
        lineNumbers: [1],
        recommendation: "r",
        confidence: "high",
      },
    ],
    analysisHistory: [],
    gitInfo,
    status: "analyzed",
  });
}

const gitInfo = (filePath: string) => readFileRecord(projectId, filePath)?.gitInfo;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-enrich-"));
  repo = path.join(tmp, "repo");
  const root = path.join(repo, "packages/web");
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("SLOPSEC_DATA_ROOT", path.join(tmp, "data"));
  fs.mkdirSync(path.join(tmp, "data", projectId), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "data", projectId, "project.json"),
    JSON.stringify({ projectId, rootPath: root, createdAt: "2026-01-01", focus: "slop" }),
  );

  fs.writeFileSync(path.join(root, "old.ts"), "x\n");
  fs.writeFileSync(path.join(root, "café.ts"), "x\n");
  git(["init", "-q"]);
  git(["remote", "add", "origin", "https://github.com/acme/app.git"]);
  git(["add", "packages/web/old.ts"]);
  const old = "2001-01-01T00:00:00Z";
  git(["commit", "-qm", "old"], { GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old });
  git(["add", "."]);
  git(["commit", "-qm", "new"]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  setLoadedConfig(defineConfig({ projects: [] }));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("enrich", () => {
  it("finds committers when the project root is a subdirectory of the repository", async () => {
    seed("café.ts");
    const messages: string[] = [];
    await enrich({ projectId, onProgress: (p) => messages.push(p.message) });
    // The index itself has the file; it isn't rescued by the per-file lookup.
    expect(messages[0]).toContain("index: 1 files");
    expect(gitInfo("café.ts")?.recentCommitters.map((c) => c.email)).toEqual(["ada@example.com"]);
  });

  it("keeps committers of files last changed before the index starts", async () => {
    seed("old.ts");
    await enrich({ projectId, force: true });
    expect(gitInfo("old.ts")?.recentCommitters.map((c) => c.email)).toEqual(["ada@example.com"]);
  });

  it("fetches ownership for files that process already gave committers", async () => {
    const ownership: OwnershipData = {
      contributors: [],
      escalationTeams: [],
      approvers: [],
      fetchedAt: "2026-01-01T00:00:00Z",
    };
    const fetchOwnership = vi.fn(async () => ownership);
    setLoadedConfig(
      defineConfig({
        projects: [],
        plugins: [{ name: "owners", ownership: { name: "owners", fetchOwnership } }],
      }),
    );
    seed("café.ts", {
      recentCommitters: [{ name: "Ada", email: "ada@example.com", date: "2026-01-01" }],
      enrichedAt: "2026-01-01T00:00:00Z",
    });

    expect((await enrich({ projectId })).enriched).toBe(1);
    expect(fetchOwnership).toHaveBeenCalledWith({ filePath: "café.ts", repo: "acme/app" });
    expect(gitInfo("café.ts")?.ownership).toEqual(ownership);
    // Nothing is missing any more, so the next run skips the file.
    expect((await enrich({ projectId })).enriched).toBe(0);
  });
});
