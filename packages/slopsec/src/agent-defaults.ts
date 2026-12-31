import { getConfig, LATEST_MODELS } from "@slopsec/core";
import { fetchProxyModels } from "./auth/cliproxy.js";
import { newestProxyModel } from "./auth/model-picker.js";
import type { ModelRoute } from "./auth/model-route.js";

/** The configured model, if it was chosen for this agent. */
function configuredModel(agentType: string): string | undefined {
  const config = getConfig();
  const configuredAgent =
    config?.defaultAgent === "claude" ? "claude-agent-sdk" : config?.defaultAgent;
  return configuredAgent === agentType ? config?.defaultModel : undefined;
}

/** Per-backend default models. Used when --model is not explicitly set. */
export function defaultModelForAgent(agentType: string): string {
  const configured = configuredModel(agentType);
  if (configured) return configured;
  switch (agentType) {
    case "codex":
      return LATEST_MODELS.codex;
    case "pi":
      return "zai/glm-5.2";
    default:
      return LATEST_MODELS.claude;
  }
}

/** Like {@link defaultModelForAgent}, but asks the proxy when that is the route. */
export async function resolveDefaultModel(
  agentType: string,
  route: ModelRoute | undefined,
): Promise<string> {
  const configured = configuredModel(agentType);
  if (configured || route?.mode !== "proxy") return defaultModelForAgent(agentType);
  const newest = newestProxyModel(await fetchProxyModels(route), agentType);
  if (!newest) throw new Error(`CLIProxyAPI lists no models for --agent ${agentType}`);
  return newest.model;
}
