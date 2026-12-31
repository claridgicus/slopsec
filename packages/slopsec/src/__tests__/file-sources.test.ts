import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveFiles } from "../file-sources.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const c of cleanups.reverse()) c();
  cleanups.length = 0;
});

function tempRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-fs-"));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const args of [
    ["init", "-q"],
    ["config", "user.email", "t@t"],
    ["config", "user.name", "t"],
    ["config", "commit.gpgsign", "false"],
  ]) {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf-8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }
  return root;
}

function gitCommit(root: string, msg: string) {
  spawnSync("git", ["add", "-A"], { cwd: root });
  const r = spawnSync("git", ["commit", "-q", "-m", msg], { cwd: root, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git commit: ${r.stderr}`);
}

function write(root: string, rel: string, content: string) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

describe("resolveFiles()", () => {
  it("--diff returns files changed between ref and HEAD", () => {
    const root = tempRepo();
    write(root, "src/keep.ts", "1\n");
    write(root, "src/changed.ts", "1\n");
    gitCommit(root, "init");

    write(root, "src/changed.ts", "2\n");
    write(root, "src/added.ts", "new\n");
    gitCommit(root, "second");

    const { filePaths, sourceLabel } = resolveFiles({ rootPath: root, diff: "HEAD~1" });
    expect(filePaths.sort()).toEqual(["src/added.ts", "src/changed.ts"]);
    expect(sourceLabel).toBe("git-diff:HEAD~1");
  });

  it("finds changes when the root is a subdirectory or a name isn't ASCII", () => {
    const repo = tempRepo();
    write(repo, "api/src/a.ts", "1\n");
    write(repo, "api/src/caf\u00e9.ts", "1\n");
    write(repo, "web/b.ts", "1\n");
    gitCommit(repo, "init");
    write(repo, "api/src/a.ts", "2\n");
    write(repo, "api/src/caf\u00e9.ts", "2\n");
    write(repo, "web/b.ts", "2\n");

    const rootPath = path.join(repo, "api");
    const changed = ["src/a.ts", "src/caf\u00e9.ts"];
    write(repo, "api/src/n\u00e9w.ts", "1\n");
    expect(resolveFiles({ rootPath, diffWorking: true }).filePaths.sort()).toEqual([
      ...changed,
      "src/n\u00e9w.ts",
    ]);
    spawnSync("git", ["add", "-u"], { cwd: repo });
    expect(resolveFiles({ rootPath, diffStaged: true }).filePaths.sort()).toEqual(changed);
    gitCommit(repo, "second");
    expect(resolveFiles({ rootPath, diff: "HEAD~1" }).filePaths.sort()).toEqual([
      ...changed,
      "src/n\u00e9w.ts",
    ]);
  });

  it("--files accepts an explicit list and drops missing entries", () => {
    const root = tempRepo();
    write(root, "real.ts", "x\n");

    const { filePaths, sourceLabel } = resolveFiles({
      rootPath: root,
      files: ["real.ts", "ghost.ts"],
    });
    expect(filePaths).toEqual(["real.ts"]);
    expect(sourceLabel).toBe("files:cli");
  });

  it("--files-from reads newline-delimited paths", () => {
    const root = tempRepo();
    write(root, "a.ts", "x\n");
    write(root, "b.ts", "x\n");

    const listPath = path.join(root, "list.txt");
    fs.writeFileSync(listPath, "a.ts\nb.ts\n\n");

    const { filePaths } = resolveFiles({ rootPath: root, filesFrom: listPath });
    expect(filePaths.sort()).toEqual(["a.ts", "b.ts"]);
  });

  it("strips leading ./ and rejects paths outside root", () => {
    const root = tempRepo();
    write(root, "real.ts", "x\n");

    const { filePaths } = resolveFiles({
      rootPath: root,
      files: ["./real.ts", "../escape.ts"],
    });
    expect(filePaths).toEqual(["real.ts"]);
  });

  it("dedupes overlapping inputs", () => {
    const root = tempRepo();
    write(root, "x.ts", "1\n");
    const { filePaths } = resolveFiles({ rootPath: root, files: ["x.ts", "x.ts", "./x.ts"] });
    expect(filePaths).toEqual(["x.ts"]);
  });
});
