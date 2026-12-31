import fs from "node:fs";
import path from "node:path";
import {
  dataDir,
  ensureProject,
  getConfig,
  type ProjectConfig,
  projectConfigPath,
  readProjectConfig,
} from "@slopsec/core";
import { getFocus, listFocuses } from "@slopsec/processor";
import { listFocusFiles } from "@slopsec/scanner";
import { DIM, RESET } from "./formatters.js";
import { validateProjectId } from "./resolve-project-id.js";
import { INFO_SETUP_INCOMPLETE_MARKER } from "./setup/project-summary.js";

const SEPARATOR = "--";
const ALL = "all";

export interface ResolvedFocus {
  /** Data namespace: `<baseId>--<focus>`. */
  projectId: string;
  /** The project as declared in slopsec.config.ts. */
  baseId: string;
  focus: string;
}

function storedFocus(projectId: string): string | undefined {
  if (!fs.existsSync(projectConfigPath(projectId))) return undefined;
  try {
    return readProjectConfig(projectId).focus;
  } catch {
    return undefined;
  }
}

/** Expand a `--focus` value: one name, several separated by commas, or `all`. */
export function focusNames(value: string): string[] {
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.includes(ALL)) return Object.keys(listFocuses());
  if (names.length === 0) throw new Error(chooseFocusMessage());
  for (const name of names) getFocus(name);
  return [...new Set(names)];
}

function chooseFocusMessage(): string {
  return (
    `Choose what to look for with --focus <name>, several names separated by commas, or --focus all.\n` +
    `  Available: ${Object.keys(listFocuses()).join(", ")}\n` +
    `  Set defaultFocus in slopsec.config.ts to make a choice permanent.`
  );
}

/**
 * Map a project id and `--focus` to the namespaces that hold each focus's
 * records. Separate namespaces let the same file be pending for one focus
 * and analyzed for another, keep reports from mixing, and let focuses run
 * side by side.
 *
 * `projectId` may already be a namespace, so the ids slopsec prints in its
 * "Next" hints and passes to sandbox workers can be used without `--focus`.
 */
export function resolveFocuses(projectId: string, requested: string | undefined): ResolvedFocus[] {
  const stored = storedFocus(projectId);
  if (stored) {
    if (requested && !focusNames(requested).includes(stored)) {
      throw new Error(
        `Project "${projectId}" holds results for focus "${stored}", not "${requested}". ` +
          `Pass the base project id with --focus ${requested}.`,
      );
    }
    getFocus(stored);
    const suffix = SEPARATOR + stored;
    const baseId = projectId.endsWith(suffix) ? projectId.slice(0, -suffix.length) : projectId;
    return [{ projectId, baseId, focus: stored }];
  }

  const choice = requested ?? getConfig()?.defaultFocus;
  if (!choice) throw new Error(chooseFocusMessage());
  return focusNames(choice).map((focus) => ({
    projectId: validateProjectId(`${projectId}${SEPARATOR}${focus}`),
    baseId: projectId,
    focus,
  }));
}

/** `resolveFocuses` for commands that handle one focus at a time. */
export function resolveFocus(projectId: string, requested: string | undefined): ResolvedFocus {
  const resolved = resolveFocuses(projectId, requested);
  if (resolved.length > 1) {
    throw new Error("This command takes one focus. Pass --focus <name>.");
  }
  return resolved[0];
}

/**
 * The focuses that have been scanned. Asking for `all` means every one that
 * has results; naming a focus that has none is an error.
 */
export function resolveScannedFocuses(
  projectId: string,
  requested: string | undefined,
): (ResolvedFocus & { project: ProjectConfig })[] {
  const resolved = resolveFocuses(projectId, requested);
  const everything = (requested ?? getConfig()?.defaultFocus)
    ?.split(",")
    .some((n) => n.trim() === ALL);
  const scanned = everything
    ? resolved.filter((focus) => fs.existsSync(projectConfigPath(focus.projectId)))
    : resolved;
  if (scanned.length === 0) {
    throw new Error(
      `Nothing has been scanned for project "${projectId}".\n` +
        `  Run: npx slopsec scan --project-id ${projectId} --focus all`,
    );
  }
  return scanned.map((focus) => ({ ...focus, project: readFocusedProject(focus) }));
}

/** Print function that names the focus on every line when several run at once. */
export function focusLogger(focus: string, many: boolean): (line?: string) => void {
  if (!many) return (line = "") => console.log(line);
  return (line = "") => {
    if (line.trim()) console.log(`${DIM}[${focus}]${RESET} ${line}`);
  };
}

/** `readProjectConfig`, with guidance when a focus hasn't been scanned yet. */
export function readFocusedProject(resolved: ResolvedFocus): ProjectConfig {
  if (!fs.existsSync(projectConfigPath(resolved.projectId))) {
    throw new Error(
      `Focus "${resolved.focus}" has not been scanned for project "${resolved.baseId}".\n` +
        `  Run: npx slopsec scan --project-id ${resolved.baseId} --focus ${resolved.focus}`,
    );
  }
  return readProjectConfig(resolved.projectId);
}

/**
 * Create the namespace for a focus. INFO.md and config.json are copied
 * from the base project the first time, then belong to the focus, so
 * measurements can be added without affecting the other focuses.
 */
export function ensureFocusProject(
  resolved: ResolvedFocus,
  rootPath: string,
  options: { copyInfo?: boolean } = {},
): void {
  ensureProject(resolved.projectId, rootPath, resolved.focus);
  for (const name of options.copyInfo === false ? ["config.json"] : ["INFO.md", "config.json"]) {
    const from = path.join(dataDir(resolved.baseId), name);
    const to = path.join(dataDir(resolved.projectId), name);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    // An unfilled template would only add noise to every prompt.
    if (fs.readFileSync(from, "utf-8").includes(INFO_SETUP_INCOMPLETE_MARKER)) continue;
    fs.copyFileSync(from, to);
  }
}

/** Files under `root` that the focus covers, minus the project's `ignorePaths`. */
export async function filesForFocus(
  focus: string,
  projectId: string,
  root: string,
): Promise<string[]> {
  const { include, exclude = [] } = getFocus(focus).files;
  let ignorePaths: string[] = [];
  const configPath = path.join(dataDir(projectId), "config.json");
  if (fs.existsSync(configPath)) {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    if (Array.isArray(raw.ignorePaths)) ignorePaths = raw.ignorePaths;
  }
  return listFocusFiles({ root, include, exclude: [...exclude, ...ignorePaths] });
}
