import { CLIPROXY_PROVIDER, cliproxyBaseUrl } from "../auth/cliproxy.js";
import {
  defaultCredentialHeaderScheme,
  type ModelAuthMode,
  type ModelRoute,
} from "../auth/model-route.js";

export interface ModelRouteCliOptions {
  modelAuth?: ModelAuthMode;
  aiProvider?: string;
  aiApiKeyEnv?: string;
  aiBaseUrl?: string;
  aiCredentialHeader?: string;
  agent?: string;
}

/** Whether any flag chooses a model route, so the configured one doesn't apply. */
export function hasModelRouteFlags(options: ModelRouteCliOptions): boolean {
  return Boolean(
    options.modelAuth ||
      options.aiProvider ||
      options.aiApiKeyEnv ||
      options.aiBaseUrl ||
      options.aiCredentialHeader,
  );
}

export function modelRouteFromCli(options: ModelRouteCliOptions): ModelRoute {
  const mode = options.modelAuth ?? "proxy";
  if (!["proxy", "gateway", "direct", "custom", "local"].includes(mode)) {
    throw new Error("--model-auth must be proxy, gateway, direct, custom, or local");
  }
  if (mode === "proxy") {
    // These flags only make sense for another mode. Without this check,
    // leaving out --model-auth would send the run to the proxy unnoticed.
    if (options.aiProvider && options.aiProvider !== CLIPROXY_PROVIDER) {
      throw new Error("--ai-provider requires --model-auth direct or custom");
    }
    if (options.aiCredentialHeader) {
      throw new Error("--ai-credential-header requires --model-auth custom");
    }
    return {
      mode,
      provider: CLIPROXY_PROVIDER,
      baseUrl: cliproxyBaseUrl(options.aiBaseUrl),
      ...(options.aiApiKeyEnv ? { apiKeyEnv: options.aiApiKeyEnv } : {}),
    };
  }
  if (mode === "gateway") return { mode, provider: "vercel" };
  if (mode === "local") return { mode, provider: "local" };
  const provider =
    options.aiProvider ??
    (options.agent === "claude" || options.agent === "claude-agent-sdk"
      ? "anthropic"
      : options.agent === "codex"
        ? "openai"
        : undefined);
  if (!provider) throw new Error(`--model-auth ${mode} requires --ai-provider`);
  if (mode === "direct") {
    return {
      mode,
      provider,
      apiKeyEnv: options.aiApiKeyEnv,
      baseUrl: options.aiBaseUrl,
    };
  }
  if (!options.aiApiKeyEnv || !options.aiBaseUrl || !options.aiCredentialHeader) {
    throw new Error(
      "--model-auth custom requires --ai-api-key-env, --ai-base-url, and --ai-credential-header",
    );
  }
  const [name, explicitScheme] = options.aiCredentialHeader.split(":");
  const scheme = explicitScheme ?? defaultCredentialHeaderScheme(name);
  if (scheme !== "bearer" && scheme !== "raw") {
    throw new Error("--ai-credential-header scheme must be bearer or raw");
  }
  return {
    mode,
    provider,
    apiKeyEnv: options.aiApiKeyEnv,
    baseUrl: options.aiBaseUrl,
    credentialHeader: { name, scheme },
  };
}
