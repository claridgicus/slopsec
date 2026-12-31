import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  completeRun,
  createRunMeta,
  ensureProject,
  getDataRoot,
  projectConfigSchema,
  readFileRecord,
  writeFileRecord,
  writeRunMeta,
} from "@slopsec/core";
import { glob } from "glob";
import { escape as escapeGlob } from "minimatch";
import type { QueueProgress } from "./types.js";

export type { QueueProgress } from "./types.js";

/**
 * Default ignore globs for scanning. Exported because direct-invocation
 * callers (`process --diff`) and setup need the same filter.
 */
export const IGNORE_DIRS = [
  "**/node_modules/**",
  "**/.git/**",
  "**/.slopsec/data/**",
  // Workspaces of deepsec, which slopsec is based on, and an earlier name of slopsec.
  "**/.deepsec/**",
  "**/.opsec/**",
  "**/dist/**",
  "**/build/**",
  "**/target/**",
  "**/.next/**",
  "**/coverage/**",
  "**/.turbo/**",
  "**/__tests__/**",
  "**/*.test.{ts,tsx,js,jsx}",
  "**/*.spec.{ts,tsx,js,jsx}",
  "**/test/**",
  "**/tests/**",
  "**/fixtures/**",
  "**/testserver/**",
  "**/*.d.ts",
  "**/jest-setup.*",
  "**/*.mdx",
  "**/*.md",
  "**/content/docs/**",
  "**/content/docs-wip/**",
];

function relativeInsideRoot(root: string, target: string): string | null {
  const rel = path.relative(root, target).replaceAll("\\", "/");
  if (!rel || rel === "." || rel.startsWith("../") || path.isAbsolute(rel)) return null;
  return rel;
}

function appendSlopsecDataIgnoreGlobs(
  absRoot: string,
  dataRoot: string,
  seenDataRoots: Set<string>,
  globs: string[],
): void {
  const absDataRoot = path.resolve(dataRoot);
  if (seenDataRoots.has(absDataRoot)) return;
  seenDataRoots.add(absDataRoot);

  const relDataRoot = relativeInsideRoot(absRoot, absDataRoot);
  if (!relDataRoot) return;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(absDataRoot, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const projectDir = path.join(absDataRoot, entry.name);
    if (!isSlopsecProjectDir(projectDir, entry.name)) continue;
    const relProject = escapeGlob(`${relDataRoot}/${entry.name}`, { magicalBraces: true });
    globs.push(
      `${relProject}/files/**`,
      `${relProject}/runs/**`,
      `${relProject}/reports/**`,
      `${relProject}/project.json`,
    );
  }
}

function isSlopsecProjectDir(projectDir: string, projectId: string): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf-8"));
    const parsed = projectConfigSchema.safeParse(raw);
    return parsed.success && parsed.data.projectId === projectId;
  } catch {
    return false;
  }
}

export function slopsecDataIgnoreGlobs(root: string): string[] {
  const absRoot = path.resolve(root);
  const globs: string[] = [];
  const seenDataRoots = new Set<string>();

  // Repos can contain both the active data root and root-level Slopsec mirrors.
  // Only ignore subtrees that prove they are Slopsec projects via project.json.
  appendSlopsecDataIgnoreGlobs(absRoot, path.resolve(getDataRoot()), seenDataRoots, globs);
  appendSlopsecDataIgnoreGlobs(absRoot, path.join(absRoot, "data"), seenDataRoots, globs);

  return globs;
}

/** Never useful to any focus, whatever its include globs say. */
const FOCUS_IGNORE = [
  "**/node_modules/**",
  "**/.git/**",
  "**/.slopsec/**",
  "**/.deepsec/**",
  "**/.opsec/**",
  "**/.claude/worktrees/**",
  "**/dist/**",
  "**/build/**",
  "**/target/**",
  "**/.next/**",
  "**/coverage/**",
  "**/.turbo/**",
  "**/vendor/**",
  "**/*.min.*",
  "**/.env*",
];

/**
 * List the files a focus covers, as sorted POSIX paths relative to
 * `root`. Unlike `IGNORE_DIRS`, this keeps tests and Markdown, because
 * some focuses exist to review them.
 */
export async function listFocusFiles(params: {
  root: string;
  include: string[];
  exclude?: string[];
}): Promise<string[]> {
  const files = await glob(params.include, {
    cwd: path.resolve(params.root),
    ignore: [...FOCUS_IGNORE, ...slopsecDataIgnoreGlobs(params.root), ...(params.exclude ?? [])],
    nodir: true,
    absolute: false,
    dot: true,
  });
  return files.map((f) => f.replaceAll("\\", "/")).sort();
}

/**
 * Record every listed file so `process()` can review it. A file that was
 * already reviewed keeps its status and findings; only its hash and scan
 * time are refreshed.
 */
export async function queueFiles(params: {
  projectId: string;
  root: string;
  /** Relative POSIX paths under `root`. Caller is responsible for ignore filtering. */
  filePaths: string[];
  /** Free-form origin label written to run-meta (e.g. "git-diff:origin/main"). */
  source?: string;
  onProgress?: (progress: QueueProgress) => void;
}): Promise<{ runId: string; filesScanned: number }> {
  const { projectId } = params;
  ensureProject(projectId, params.root);
  const absRoot = path.resolve(params.root);
  // Tolerate Windows-style separators in caller input.
  const filePaths = [...new Set(params.filePaths.map((p) => p.replaceAll("\\", "/")))];

  const meta = createRunMeta({
    projectId,
    rootPath: absRoot,
    type: "scan",
    scannerConfig: { mode: "files", source: params.source, fileCount: filePaths.length },
  });
  writeRunMeta(meta);

  let filesScanned = 0;
  for (const filePath of filePaths) {
    const absPath = path.join(absRoot, filePath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      params.onProgress?.({ message: `Skipping missing file: ${filePath}`, filePath });
      continue;
    }

    let fileHash = "";
    try {
      // Line endings are normalized so a Windows checkout hashes the same.
      const content = fs.readFileSync(absPath, "utf-8").replaceAll("\r\n", "\n");
      if (content) fileHash = crypto.createHash("sha256").update(content).digest("hex");
    } catch {
      // Unreadable. Still queue it, so the reviewer can say so.
    }

    const record = readFileRecord(projectId, filePath) ?? {
      filePath,
      projectId,
      findings: [],
      analysisHistory: [],
      status: "pending" as const,
    };
    writeFileRecord({
      ...record,
      lastScannedAt: new Date().toISOString(),
      lastScannedRunId: meta.runId,
      fileHash,
    });
    filesScanned++;
    params.onProgress?.({ message: `Queued ${filePath}`, filePath });
  }

  completeRun(projectId, meta.runId, "done", { filesScanned });
  return { runId: meta.runId, filesScanned };
}
