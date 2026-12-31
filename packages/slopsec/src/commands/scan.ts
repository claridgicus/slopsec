import fs from "node:fs";
import path from "node:path";
import { dataDir, findProject, getConfigPath, projectConfigPath } from "@slopsec/core";
import { queueFiles } from "@slopsec/scanner";
import { ensureFocusProject, filesForFocus, type ResolvedFocus, resolveFocuses } from "../focus.js";
import { BOLD, CYAN, DIM, GREEN, RESET, YELLOW } from "../formatters.js";
import { requireExistingDir } from "../require-dir.js";
import { resolveProjectId } from "../resolve-project-id.js";
import { EMPTY_FOCUS_HINT } from "../setup/focus-prompt.js";

/**
 * Resolve the root directory to scan, in precedence order:
 *   1. `--root` flag (override; required for first-time scans, sandbox runs)
 *   2. `findProject(id).root` from the loaded `slopsec.config.ts`
 *      (resolved relative to the config file's directory)
 *   3. `data/<id>/project.json:rootPath` from `init` or `init-project`, or from
 *      an earlier scan of one of the requested focuses
 *   4. Throw with actionable guidance.
 *
 * Every resolved path is verified to exist and be a directory.
 */
function resolveScanRoot(focuses: ResolvedFocus[], root?: string): string {
  const { baseId } = focuses[0];
  if (root) {
    return requireExistingDir(root, "--root");
  }

  const projectFromConfig = findProject(baseId);
  const configPath = getConfigPath();
  if (projectFromConfig && configPath) {
    const configDir = path.dirname(configPath);
    const resolved = path.resolve(configDir, projectFromConfig.root);
    return requireExistingDir(resolved, `slopsec.config.ts (${configPath})`);
  }

  for (const id of [baseId, ...focuses.map((focus) => focus.projectId)]) {
    const projectJsonPath = projectConfigPath(id);
    if (!fs.existsSync(projectJsonPath)) continue;
    const stored = JSON.parse(fs.readFileSync(projectJsonPath, "utf-8"));
    if (typeof stored.rootPath === "string") {
      return requireExistingDir(stored.rootPath, `${projectJsonPath}:rootPath`);
    }
  }

  throw new Error(
    `No root path for project "${baseId}".\n` +
      `  Pass --root <path>, or add the project to slopsec.config.ts:\n` +
      `    projects: [{ id: "${baseId}", root: "<path>" }]`,
  );
}

/** Queue every file the focus covers. Returns how many. */
async function scanForFocus(resolved: ResolvedFocus, root: string): Promise<number> {
  const { projectId, focus } = resolved;
  const filePaths = await filesForFocus(focus, projectId, root);
  if (filePaths.length === 0) {
    const hint = EMPTY_FOCUS_HINT[focus];
    console.log(`  ${YELLOW}${focus}: no files match.${RESET}${hint ? ` ${hint}` : ""}`);
    return 0;
  }
  ensureFocusProject(resolved, root);
  const { filesScanned } = await queueFiles({
    projectId,
    root,
    filePaths,
    source: `focus:${focus}`,
  });
  console.log(`  ${GREEN}${focus}: ${filesScanned} file(s) queued.${RESET}`);
  return filesScanned;
}

export async function scanCommand(opts: { projectId?: string; focus?: string; root?: string }) {
  const focuses = resolveFocuses(resolveProjectId(opts.projectId), opts.focus);
  const { baseId } = focuses[0];
  const root = resolveScanRoot(focuses, opts.root);
  console.log(`${BOLD}Scanning${RESET} ${root}`);
  const queued: ResolvedFocus[] = [];
  for (const focus of focuses) {
    if ((await scanForFocus(focus, root)) > 0) queued.push(focus);
  }
  if (queued.length === 0) return;
  for (const { projectId } of queued) {
    console.log(
      `${DIM}Add measurements the agent should use to ${dataDir(projectId)}/INFO.md${RESET}`,
    );
  }
  console.log();
  console.log(`${BOLD}Next${RESET}`);
  console.log(
    `  ${CYAN}npx slopsec process --project-id ${baseId} --focus ${queued.map((f) => f.focus).join(",")}${RESET}`,
  );
}
