import type { FocusDefinition, ProjectConfig } from "@slopsec/core";
import { getFocus, listFocuses } from "./prompt/focuses.js";

/** A base project only holds the results of its focuses. */
export function requireFocus(project: ProjectConfig): FocusDefinition {
  if (project.focus) return getFocus(project.focus);
  throw new Error(
    `Project "${project.projectId}" has no focus. Pass --focus <name>, or set defaultFocus in ` +
      `slopsec.config.ts. Available: ${Object.keys(listFocuses()).join(", ")}`,
  );
}
