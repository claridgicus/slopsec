import fs from "node:fs";
import path from "node:path";
import { findProject } from "./config.js";
import { baseProjectId, dataDir } from "./paths.js";
import { readProjectConfig } from "./run.js";

export interface ProjectSettings {
  /** Repo context for prompts: the declared `infoMarkdown`, or INFO.md. */
  info: string;
  promptAppend?: string;
  priorityPaths: string[];
  ignorePaths: string[];
}

function readIfPresent(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

function storedBaseId(projectId: string): string {
  try {
    return baseProjectId(projectId, readProjectConfig(projectId).focus);
  } catch {
    return projectId;
  }
}

/**
 * Settings for one data directory, merged from its files and the project's
 * declaration in slopsec.config.ts. A field in config.json wins over the
 * declaration. A focus uses the base project's config.json until its first
 * scan copies the file. Pass `baseId` when that scan may not have happened,
 * because the link is otherwise read from project.json.
 */
export function readProjectSettings(
  projectId: string,
  baseId: string = storedBaseId(projectId),
): ProjectSettings {
  const declared = findProject(baseId);
  let file: Partial<Omit<ProjectSettings, "info">> = {};
  for (const id of new Set([projectId, baseId])) {
    const configPath = path.join(dataDir(id), "config.json");
    const raw = readIfPresent(configPath);
    if (raw === undefined) continue;
    try {
      file = JSON.parse(raw) ?? {};
    } catch (err) {
      throw new Error(`Invalid JSON in ${configPath}: ${err instanceof Error ? err.message : err}`);
    }
    break;
  }
  return {
    info: declared?.infoMarkdown ?? readIfPresent(path.join(dataDir(projectId), "INFO.md")) ?? "",
    promptAppend: file.promptAppend ?? declared?.promptAppend,
    priorityPaths: file.priorityPaths ?? declared?.priorityPaths ?? [],
    ignorePaths: file.ignorePaths ?? [],
  };
}
