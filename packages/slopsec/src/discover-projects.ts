import fs from "node:fs";
import path from "node:path";
import { getDataRoot } from "@slopsec/core";

/** Ids of the projects under the data root, in name order. */
export function discoverProjects(): string[] {
  const dataRoot = path.resolve(getDataRoot());
  if (!fs.existsSync(dataRoot)) return [];
  return fs
    .readdirSync(dataRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dataRoot, e.name, "project.json")))
    .map((e) => e.name)
    .sort();
}

/** A project id and the ids of its goals. An id that already names a goal stays on its own. */
export function withGoals(projectId: string): string[] {
  return [projectId, ...discoverProjects().filter((id) => id.startsWith(`${projectId}--`))];
}
