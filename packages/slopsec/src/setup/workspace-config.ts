import fs from "node:fs";
import path from "node:path";
import type { ModelRoute } from "../auth/model-route.js";

const ROUTE_MARKER = "// <slopsec:model-route>";
const FOCUS_MARKER = "// <slopsec:default-focus>";
const AGENT_MARKER = "// <slopsec:default-agent>";
const MODEL_MARKER = "// <slopsec:default-model>";
const THINKING_MARKER = "// <slopsec:default-thinking-level>";

/** Lines setup wrote for `key`. Everything else in the file belongs to the user. */
function generatedLine(key: string, marker: string): RegExp {
  return new RegExp(`^[ \\t]*${key}:.*${marker}.*(?:\\n|$)`, "m");
}

/**
 * Whether the source sets `key` anywhere, on its own line or not. This can be
 * wrong about a nested key or a comment. Then setup warns that a value wasn't
 * saved, which beats adding a second copy of a key.
 */
function hasSetting(source: string, key: string): boolean {
  return new RegExp(`(?:^|[{,])\\s*(["']?)${key}\\1\\s*[:,}]`, "m").test(source);
}

/** Add or update a line setup owns. A hand-written setting is left alone. */
function upsertConfigLine(source: string, key: string, value: unknown, marker: string): string {
  const generated = generatedLine(key, marker);
  const others = source.replace(generated, "");
  if (hasSetting(others, key)) return others;
  const line = `${key}: ${JSON.stringify(value)}, ${marker}`;
  if (generated.test(source)) return source.replace(generated, () => `  ${line}\n`);
  return source.replace(/defineConfig\(\{\s*/, () => `defineConfig({\n  ${line}\n  `);
}

/**
 * Record the selected route in the generated config before any interruptible
 * setup work runs. Setup only records its own checkpoint once login succeeds,
 * and a one-off `--model-auth` isn't repeated on resume, so without this an
 * interrupt in between loses the choice.
 */
export function persistWorkspaceConfigRoute(workspaceDir: string, route: ModelRoute): void {
  const file = path.join(workspaceDir, "slopsec.config.ts");
  fs.writeFileSync(
    file,
    upsertConfigLine(fs.readFileSync(file, "utf8"), "ai", route, ROUTE_MARKER),
  );
}

/** Make a choice of focuses the default for later commands. A hand-written setting is left alone. */
export function persistWorkspaceConfigFocus(workspaceDir: string, focus: string): void {
  const file = path.join(workspaceDir, "slopsec.config.ts");
  const source = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, upsertConfigLine(source, "defaultFocus", focus, FOCUS_MARKER));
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

/** Record the model a run uses, so later commands use the same one. Hand-written settings stay. */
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
  let source = upsertConfigLine(input, "ai", route, ROUTE_MARKER);
  source = upsertConfigLine(source, "defaultAgent", agentType, AGENT_MARKER);
  source = upsertConfigLine(source, "defaultModel", model, MODEL_MARKER);
  source = thinkingLevel
    ? upsertConfigLine(source, "defaultThinkingLevel", thinkingLevel, THINKING_MARKER)
    : source.replace(generatedLine("defaultThinkingLevel", THINKING_MARKER), "");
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
  const markers = {
    ai: ROUTE_MARKER,
    defaultAgent: AGENT_MARKER,
    defaultModel: MODEL_MARKER,
    defaultThinkingLevel: THINKING_MARKER,
  };
  const handWritten = Object.entries(markers).some(([key, marker]) =>
    hasSetting(source.replace(generatedLine(key, marker), ""), key),
  );
  if (handWritten || !/defineConfig\(\{/.test(source)) {
    throw new Error(
      `${file} has its own model settings, so it was not changed. Set these in it:\n` +
        settings.map(([key, value]) => `  ${key}: ${value},`).join("\n"),
    );
  }
  fs.writeFileSync(file, upsertModelLines(source, route, agentType, model, thinkingLevel));
}
