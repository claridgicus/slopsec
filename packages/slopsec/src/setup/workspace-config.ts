import fs from "node:fs";
import path from "node:path";
import type { ModelRoute } from "../auth/model-route.js";

const ROUTE_MARKER = "// <slopsec:model-route>";
const FOCUS_MARKER = "// <slopsec:default-focus>";
const AGENT_MARKER = "// <slopsec:default-agent>";
const MODEL_MARKER = "// <slopsec:default-model>";
const THINKING_MARKER = "// <slopsec:default-thinking-level>";

function upsertConfigLine(
  source: string,
  options: {
    key: string;
    value: string;
    marker: string;
  },
): string {
  const line = `${options.key}: ${JSON.stringify(options.value)}, ${options.marker}`;
  if (source.includes(options.marker)) {
    return source.replace(new RegExp(`^\\s*${options.key}:.*$`, "m"), `  ${line}`);
  }
  return source.replace(/defineConfig\(\{\s*/, (match) => `${match}${line}\n  `);
}

function upsertRouteLine(source: string, route: ModelRoute): string {
  const line = `ai: ${JSON.stringify(route)}, ${ROUTE_MARKER}`;
  if (source.includes(ROUTE_MARKER)) {
    return source.replace(/^\s*ai:.*<slopsec:model-route>.*$/m, `  ${line}`);
  }
  return source.replace(/defineConfig\(\{\s*/, (match) => `${match}${line}\n  `);
}

/**
 * Record the selected route in the generated config before any interruptible
 * setup work runs. Setup only records its own checkpoint once login succeeds,
 * and init only prompts for a route on a first run, so without this an
 * interrupt in between loses the choice.
 */
export function persistWorkspaceConfigRoute(workspaceDir: string, route: ModelRoute): void {
  const file = path.join(workspaceDir, "slopsec.config.ts");
  fs.writeFileSync(file, upsertRouteLine(fs.readFileSync(file, "utf8"), route));
}

/** Make a choice of focuses the default for later commands. A hand-written setting is left alone. */
export function persistWorkspaceConfigFocus(workspaceDir: string, focus: string): void {
  const file = path.join(workspaceDir, "slopsec.config.ts");
  const source = fs.readFileSync(file, "utf8");
  if (/^\s*defaultFocus\s*:/m.test(source) && !source.includes(FOCUS_MARKER)) return;
  fs.writeFileSync(
    file,
    upsertConfigLine(source, { key: "defaultFocus", value: focus, marker: FOCUS_MARKER }),
  );
}

export function readWorkspaceConfigFocus(workspaceDir: string): string | undefined {
  const file = path.join(workspaceDir, "slopsec.config.ts");
  if (!fs.existsSync(file)) return undefined;
  return fs.readFileSync(file, "utf8").match(/^\s*defaultFocus\s*:\s*["']([^"']+)["']/m)?.[1];
}

/** Route recorded by {@link persistWorkspaceConfigRoute} or a previous setup run. */
export function readWorkspaceConfigRoute(workspaceDir: string): ModelRoute | undefined {
  let source: string;
  try {
    source = fs.readFileSync(path.join(workspaceDir, "slopsec.config.ts"), "utf8");
  } catch {
    return undefined;
  }
  const match = source.match(/^\s*ai:\s*(.*),\s*\/\/ <slopsec:model-route>/m);
  if (!match) return undefined;
  try {
    const route = JSON.parse(match[1]) as ModelRoute;
    if (typeof route?.mode !== "string" || typeof route.provider !== "string") return undefined;
    return route;
  } catch {
    // A hand-edited route line is not authoritative; fall back to prompting.
    return undefined;
  }
}

/** Record the model a run uses, so later commands use the same one. */
export function reconcileWorkspaceConfig(
  workspaceDir: string,
  route: ModelRoute,
  agentType: string,
  model: string,
  thinkingLevel?: string,
): void {
  const file = path.join(workspaceDir, "slopsec.config.ts");
  const source = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, upsertModelLines(source, route, agentType, model, thinkingLevel));
}

function upsertModelLines(
  input: string,
  route: ModelRoute,
  agentType: string,
  model: string,
  thinkingLevel?: string,
): string {
  let source = upsertRouteLine(input, route);

  const agentLine = `defaultAgent: ${JSON.stringify(agentType)}, ${AGENT_MARKER}`;
  if (source.includes(AGENT_MARKER)) {
    source = source.replace(/^\s*defaultAgent:.*<slopsec:default-agent>.*$/m, `  ${agentLine}`);
  } else if (/^\s*defaultAgent\s*:/m.test(source)) {
    source = source.replace(/^\s*defaultAgent\s*:.*$/m, `  ${agentLine}`);
  } else {
    source = source.replace(/defineConfig\(\{\s*/, (match) => `${match}${agentLine}\n  `);
  }
  source = upsertConfigLine(source, { key: "defaultModel", value: model, marker: MODEL_MARKER });
  if (thinkingLevel) {
    source = upsertConfigLine(source, {
      key: "defaultThinkingLevel",
      value: thinkingLevel,
      marker: THINKING_MARKER,
    });
  } else if (source.includes(THINKING_MARKER)) {
    source = source.replace(
      /^\s*defaultThinkingLevel:.*<slopsec:default-thinking-level>.*\n?/m,
      "",
    );
  }
  return source;
}

/**
 * Save a model choice to a config file slopsec may not have generated. Settings
 * written by hand carry no marker, and adding a second copy of a key would
 * break the file, so those are left to the user.
 */
export function saveModelSelection(
  file: string,
  selection: { route: ModelRoute; agentType: string; model: string; thinkingLevel?: string },
): void {
  const source = fs.readFileSync(file, "utf8");
  const { route, agentType, model, thinkingLevel } = selection;
  const settings = [
    ["ai", JSON.stringify(route)],
    ["defaultAgent", JSON.stringify(agentType)],
    ["defaultModel", JSON.stringify(model)],
    ...(thinkingLevel ? [["defaultThinkingLevel", JSON.stringify(thinkingLevel)]] : []),
  ];
  const handWritten = source
    .split("\n")
    .some(
      (line) =>
        /^\s*(?:ai|defaultAgent|defaultModel|defaultThinkingLevel)\s*:/.test(line) &&
        !line.includes("// <slopsec:"),
    );
  if (handWritten || !/defineConfig\(\{/.test(source)) {
    throw new Error(
      `${file} has its own model settings, so it was not changed. Set these in it:\n` +
        settings.map(([key, value]) => `  ${key}: ${value},`).join("\n"),
    );
  }
  fs.writeFileSync(file, upsertModelLines(source, route, agentType, model, thinkingLevel));
}
