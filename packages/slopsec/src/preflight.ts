// Checks that run before an agent SDK starts. A missing credential otherwise
// surfaces deep in an SDK, with no hint about which variable to set.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getConfig } from "@slopsec/core";
import {
  applyResolvedModelRoute,
  modelRouteCompatibilityError,
  type ResolvedModelRoute,
  resolveModelRoute,
} from "./auth/model-route.js";

const SETUP_DOC_URL = "https://github.com/claridgicus/slopsec/blob/main/docs/models.md";

/** Set the environment variables for the model route in slopsec.config.ts. */
export async function applyConfiguredModelRoute(
  agentType: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedModelRoute | undefined> {
  const route = getConfig()?.ai;
  if (!route) return undefined;
  // The configured route is a default. For another agent, fall back to that
  // agent's normal credential discovery.
  if (modelRouteCompatibilityError(route, agentType)) return undefined;
  // The agent uses its own login on this machine.
  if (route.mode === "local") return undefined;
  const resolved = await resolveModelRoute(route, { agentType, env });
  applyResolvedModelRoute(resolved, env);
  return resolved;
}

/**
 * Walk `$PATH` looking for a binary. Used as a positive signal that an
 * agent CLI (`claude`) is set up on this host — if it's
 * installed, the user almost certainly logged in too, and the SDK will
 * use whatever auth that CLI manages (Keychain on macOS, file on Linux,
 * OAuth token env var, etc.). If they happen to be installed but not
 * logged in, the SDK errors clearly at first call — better than us
 * pre-blocking with a verbose pile of options.
 *
 * Synchronous PATH walk is cheap enough for preflight; using `execSync`
 * would also work but adds a fork.
 */
function whichSync(bin: string): boolean {
  const pathEnv = process.env.PATH || "";
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    if (existsSync(join(dir, bin))) return true;
    if (process.platform === "win32") {
      if (existsSync(join(dir, `${bin}.exe`))) return true;
      if (existsSync(join(dir, `${bin}.cmd`))) return true;
    }
  }
  return false;
}

/**
 * Like the `claude` check, but stricter: codex-sdk.ts mirrors the user's
 * `auth.json` into a per-invocation tempdir, so we need that file to
 * actually exist. `which codex` alone isn't enough — a logged-out
 * codex CLI would start without a credential and 401. Honors `CODEX_HOME`.
 */
function hasLocalCodexAgent(): boolean {
  const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
  return existsSync(join(codexHome, "auth.json"));
}

function hasLocalPiAgent(): boolean {
  const piHome = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  return existsSync(join(piHome, "auth.json"));
}

/** What to set for each built-in backend. Agents from plugins check their own credentials. */
const MISSING_CREDENTIAL: Record<string, { agent: string; variable: string }> = {
  "claude-agent-sdk": { agent: "claude", variable: "ANTHROPIC_API_KEY" },
  codex: { agent: "codex", variable: "OPENAI_API_KEY" },
  pi: { agent: "pi", variable: "OPENAI_API_KEY, ANTHROPIC_API_KEY" },
};

/**
 * Throw when the chosen agent has no credential it can use. Callers skip this
 * when `applyConfiguredModelRoute` resolved a route, which already proves its
 * credential exists.
 */
export function assertAgentCredential(
  agentType = "claude-agent-sdk",
  options: { aiApiKeyEnv?: string } = {},
): void {
  const missing = MISSING_CREDENTIAL[agentType];
  if (!missing) return;

  // With a local route, the agent SDK reports a missing login itself. The proxy
  // holds the provider logins, and its own key is optional.
  const mode = getConfig()?.ai?.mode;
  if (mode === "local" || mode === "proxy") return;

  const { env } = process;
  const anthropic = Boolean(env.ANTHROPIC_AUTH_TOKEN);
  const available =
    agentType === "codex"
      ? env.OPENAI_API_KEY || anthropic || hasLocalCodexAgent()
      : agentType === "pi"
        ? (options.aiApiKeyEnv && env[options.aiApiKeyEnv]) ||
          anthropic ||
          env.ANTHROPIC_API_KEY ||
          env.OPENAI_API_KEY ||
          hasLocalPiAgent()
        : anthropic || env.ANTHROPIC_API_KEY || whichSync("claude");
  if (available) return;
  throw new Error(
    `Missing AI credentials for --agent ${missing.agent}.\n` +
      `\n` +
      `  Use CLIProxyAPI:      npx slopsec setup --model-auth proxy\n` +
      `  Or add to .env.local: ${[missing.variable, options.aiApiKeyEnv].filter(Boolean).join(" or ")}\n` +
      `  Setup: ${SETUP_DOC_URL}`,
  );
}
