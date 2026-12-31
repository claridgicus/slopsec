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

/** Dependencies, build output, and other tools' workspaces. Never worth reading. */
const COMMON_IGNORE = [
  "**/node_modules/**",
  "**/.git/**",
  // Workspaces of deepsec, which slopsec is based on, and an earlier name of slopsec.
  "**/.deepsec/**",
  "**/.opsec/**",
  "**/dist/**",
  "**/build/**",
  "**/target/**",
  "**/.next/**",
  "**/coverage/**",
  "**/.turbo/**",
];

/** What setup leaves out when it lists the repository for the project summary. */
export const IGNORE_DIRS = [
  ...COMMON_IGNORE,
  "**/.slopsec/data/**",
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
  if (!rel || rel.startsWith("../") || path.isAbsolute(rel)) return null;
  return rel;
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

  // Repos can contain both the active data root and root-level Slopsec mirrors.
  // Only ignore subtrees that prove they are Slopsec projects via project.json.
  for (const dataRoot of new Set([path.resolve(getDataRoot()), path.join(absRoot, "data")])) {
    const relDataRoot = relativeInsideRoot(absRoot, dataRoot);
    if (!relDataRoot) continue;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dataRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!isSlopsecProjectDir(path.join(dataRoot, entry.name), entry.name)) continue;
      // glob drops the escapes from braces in `ignore`, so match them with `?`.
      const relProject = escapeGlob(`${relDataRoot}/${entry.name}`).replace(/[{}]/g, "?");
      globs.push(
        `${relProject}/files/**`,
        `${relProject}/runs/**`,
        `${relProject}/reports/**`,
        `${relProject}/project.json`,
      );
    }
  }
  return globs;
}

/** Never useful to any focus, whatever its include globs say. */
const FOCUS_IGNORE = [
  ...COMMON_IGNORE,
  "**/.slopsec/**",
  "**/.claude/worktrees/**",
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
    posix: true,
  });
  return files.sort();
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
    scannerConfig: { source: params.source, fileCount: filePaths.length },
  });
  writeRunMeta(meta);

  let filesScanned = 0;
  for (const filePath of filePaths) {
    const absPath = path.join(absRoot, filePath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) continue;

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
  }

  completeRun(projectId, meta.runId, "done", { filesScanned });
  return { runId: meta.runId, filesScanned };
}
