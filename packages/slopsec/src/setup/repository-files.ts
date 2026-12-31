import fs from "node:fs";
import path from "node:path";
import { IGNORE_DIRS, slopsecDataIgnoreGlobs } from "@slopsec/scanner";
import { minimatch } from "minimatch";

export function setupRepositoryIgnoreGlobs(root: string, workspaceDir?: string): string[] {
  const absoluteRoot = path.resolve(root);
  const ignores = [...slopsecDataIgnoreGlobs(absoluteRoot)];
  if (workspaceDir) {
    const relative = path
      .relative(absoluteRoot, path.resolve(workspaceDir))
      .split(path.sep)
      .join("/");
    if (relative && relative !== "." && !relative.startsWith("../") && !path.isAbsolute(relative)) {
      ignores.push(`${relative}/**`);
    }
  }
  return [...new Set(ignores)];
}

export function listRepositoryFiles(
  root: string,
  additionalIgnores: readonly string[] = [],
): string[] {
  const absoluteRoot = path.resolve(root);
  const ignores = [...IGNORE_DIRS, ...slopsecDataIgnoreGlobs(absoluteRoot), ...additionalIgnores];
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      const relative = path.relative(absoluteRoot, absolute).split(path.sep).join("/");
      const ignored = ignores.some(
        (glob) =>
          minimatch(relative, glob, { dot: true }) ||
          (entry.isDirectory() && minimatch(`${relative}/__slopsec_entry__`, glob, { dot: true })),
      );
      if (ignored) continue;
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) files.push(relative);
    }
  };
  visit(absoluteRoot);
  return files.sort();
}
