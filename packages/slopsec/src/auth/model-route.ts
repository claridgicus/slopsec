import type { CredentialHeaderScheme, ModelAuthMode, ModelRoute } from "@slopsec/core";
import {
  CLIPROXY_KEY_ENV,
  CLIPROXY_PLACEHOLDER_KEY,
  CLIPROXY_PROVIDER,
  cliproxyBaseUrl,
  fetchProxyModels,
} from "./cliproxy.js";

export type { CredentialHeaderScheme, ModelAuthMode, ModelRoute };

export interface ResolvedModelRoute {
  route: ModelRoute;
  credentialEnv: string;
  /** Never serialize this result into setup state. */
  credential: string;
  environment: Record<string, string>;
  /** The request header that carries the credential. */
  header: { name: string; value: string };
}

export interface ResolveModelRouteOptions {
  agentType: string;
  env?: NodeJS.ProcessEnv;
}

const DEFAULTS: Record<string, { env: string; baseUrl: string }> = {
  anthropic: {
    env: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com",
  },
  openai: {
    env: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
  },
};

function checkedUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }
  if (url.protocol !== "https:") throw new Error(`${label} must use https`);
  if (url.username || url.password) throw new Error(`${label} must not contain credentials`);
  return url;
}

export function modelRouteCompatibilityError(
  route: ModelRoute,
  agentType: string,
): string | undefined {
  if (route.mode === "custom" && agentType !== "pi") {
    return `Custom model routes require --agent pi (received ${agentType})`;
  }
  if (route.mode === "direct" && route.provider === "anthropic" && agentType === "codex") {
    return "Direct Anthropic credentials are not compatible with --agent codex";
  }
  if (route.mode === "direct" && route.provider === "openai" && agentType === "claude-agent-sdk") {
    return "Direct OpenAI credentials are not compatible with --agent claude";
  }
  return undefined;
}

function assertCompatible(route: ModelRoute, agentType: string): void {
  const error = modelRouteCompatibilityError(route, agentType);
  if (error) throw new Error(error);
}

export function defaultCredentialHeaderScheme(name: string): CredentialHeaderScheme {
  return name.toLowerCase() === "authorization" ? "bearer" : "raw";
}

function headerValue(scheme: CredentialHeaderScheme, credential: string): string {
  return scheme === "bearer" ? `Bearer ${credential}` : credential;
}

export async function resolveModelRoute(
  route: ModelRoute,
  options: ResolveModelRouteOptions,
): Promise<ResolvedModelRoute> {
  const env = options.env ?? process.env;
  assertCompatible(route, options.agentType);

  if (route.mode === "local") {
    // Local subscriptions delegate auth to the machine-wide claude/codex/pi
    // login. There is no env var to read and no header to send, so this
    // route can never be resolved — callers must short-circuit before here.
    throw new Error("Local model routes use the agent's own login and have no credential to read");
  }

  if (route.mode === "proxy") {
    if (route.provider !== CLIPROXY_PROVIDER) {
      throw new Error(`Proxy mode only supports provider "${CLIPROXY_PROVIDER}"`);
    }
    const credentialEnv = route.apiKeyEnv ?? CLIPROXY_KEY_ENV;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(credentialEnv)) {
      throw new Error("Proxy model routes require a valid apiKeyEnv");
    }
    const credential = env[credentialEnv] || CLIPROXY_PLACEHOLDER_KEY;
    const baseUrl = cliproxyBaseUrl(route.baseUrl);
    return {
      route: { ...route, baseUrl },
      credentialEnv,
      credential,
      environment: {
        [credentialEnv]: credential,
        ...(options.agentType === "codex"
          ? { OPENAI_API_KEY: credential, OPENAI_BASE_URL: `${baseUrl}/v1` }
          : options.agentType === "pi"
            ? {}
            : { ANTHROPIC_AUTH_TOKEN: credential, ANTHROPIC_BASE_URL: baseUrl }),
      },
      header: { name: "authorization", value: `Bearer ${credential}` },
    };
  }

  if (route.mode === "direct") {
    const defaults = DEFAULTS[route.provider];
    if (!defaults) throw new Error(`Unsupported direct model provider: ${route.provider}`);
    const credentialEnv = route.apiKeyEnv ?? defaults.env;
    const credential = env[credentialEnv];
    if (!credential) throw new Error(`Selected ${route.provider} route requires ${credentialEnv}`);
    const baseUrl = route.baseUrl ?? defaults.baseUrl;
    checkedUrl(baseUrl, "AI base URL");
    const isAnthropic = route.provider === "anthropic";
    return {
      route: { ...route, apiKeyEnv: credentialEnv, baseUrl },
      credentialEnv,
      credential,
      environment: isAnthropic
        ? { ANTHROPIC_API_KEY: credential, ANTHROPIC_BASE_URL: baseUrl }
        : { OPENAI_API_KEY: credential, OPENAI_BASE_URL: baseUrl },
      header: isAnthropic
        ? { name: "x-api-key", value: credential }
        : { name: "authorization", value: `Bearer ${credential}` },
    };
  }

  if (route.mode !== "custom") {
    throw new Error(
      `slopsec has no "${route.mode}" model route. Change \`ai\` in slopsec.config.ts, or run \`npx slopsec init --model-auth proxy\`.`,
    );
  }
  const credentialEnv = route.apiKeyEnv;
  if (!credentialEnv || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(credentialEnv)) {
    throw new Error("Custom model routes require a valid apiKeyEnv");
  }
  if (!route.baseUrl) throw new Error("Custom model routes require an HTTPS baseUrl");
  const { credentialHeader } = route;
  if (!credentialHeader?.name || !/^[A-Za-z0-9-]+$/.test(credentialHeader.name)) {
    throw new Error("Custom model routes require a valid credentialHeader name");
  }
  checkedUrl(route.baseUrl, "Custom AI base URL");
  const credential = env[credentialEnv];
  if (!credential) throw new Error(`Selected custom route requires ${credentialEnv}`);
  return {
    route,
    credentialEnv,
    credential,
    environment: {
      [credentialEnv]: credential,
      SLOPSEC_PI_AI_BASE_URL: route.baseUrl,
    },
    header: {
      name: credentialHeader.name.toLowerCase(),
      value: headerValue(credentialHeader.scheme, credential),
    },
  };
}

export function applyResolvedModelRoute(
  resolved: ResolvedModelRoute,
  env: NodeJS.ProcessEnv = process.env,
): void {
  // Claude Code prefers a bearer token over an API key, so a leftover token
  // would win over an explicitly selected direct route.
  if (resolved.route.mode === "direct" && resolved.route.provider === "anthropic") {
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  // The reverse for the proxy: a real Anthropic key in the environment must
  // not be sent to it alongside the proxy's own token.
  if (resolved.route.mode === "proxy" && resolved.environment.ANTHROPIC_AUTH_TOKEN) {
    delete env.ANTHROPIC_API_KEY;
  }
  for (const [name, value] of Object.entries(resolved.environment)) {
    env[name] = value;
  }
}

export type ModelRouteVerifier = (route: ResolvedModelRoute) => Promise<void>;

function modelsEndpoint(route: ResolvedModelRoute): URL {
  const base = new URL(route.route.baseUrl!);
  const anthropic = route.route.provider === "anthropic";
  base.pathname = `${base.pathname.replace(/\/$/, "")}${anthropic ? "/v1/models" : "/models"}`;
  base.search = anthropic ? "?limit=1" : "";
  return base;
}

/** Cheap authenticated capability request used by production onboarding. */
export async function verifyModelRouteWithFetch(
  route: ResolvedModelRoute,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (route.route.mode === "proxy") {
    await fetchProxyModels(route.route, {
      env: { [route.credentialEnv]: route.credential },
      fetchImpl,
    });
    return;
  }
  const endpoint = modelsEndpoint(route);
  const headers: Record<string, string> = {
    [route.header.name]: route.header.value,
  };
  if (route.route.provider === "anthropic") headers["anthropic-version"] = "2023-06-01";
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error: any) {
    throw new Error(`Model route verification failed: ${error?.message ?? error}`);
  }
  if (!response.ok) {
    throw new Error(`Model route verification failed with HTTP ${response.status}`);
  }
}
