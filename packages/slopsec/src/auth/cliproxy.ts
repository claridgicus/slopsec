import type { ModelRoute } from "./model-route.js";

export const CLIPROXY_PROVIDER = "cliproxy";
export const CLIPROXY_DEFAULT_BASE_URL = "http://127.0.0.1:8317";
export const CLIPROXY_KEY_ENV = "CLIPROXY_API_KEY";
/** Sent when no key is set. The agent SDKs refuse an empty credential. */
export const CLIPROXY_PLACEHOLDER_KEY = "cliproxy";

export const DEFAULT_MODEL_ROUTE: ModelRoute = {
  mode: "proxy",
  provider: CLIPROXY_PROVIDER,
  baseUrl: CLIPROXY_DEFAULT_BASE_URL,
};

export interface ProxyModel {
  id: string;
  ownedBy?: string;
  created?: number;
}

/**
 * Root URL of the proxy, without a trailing slash or `/v1`. Plain http is
 * allowed because the proxy normally listens on this machine.
 */
export function cliproxyBaseUrl(value: string = CLIPROXY_DEFAULT_BASE_URL): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("CLIProxyAPI base URL must be a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("CLIProxyAPI base URL must use http or https");
  }
  if (url.username || url.password) {
    throw new Error("CLIProxyAPI base URL must not contain credentials");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}`;
}

/** Image generators and Codex's internal reviewer can't run a scan. */
function canReview(id: string): boolean {
  return !/(?:^|-)image(?:-|$)/i.test(id) && id !== "codex-auto-review";
}

/** Models the running proxy offers for reviews, newest first. */
export async function fetchProxyModels(
  route: ModelRoute,
  options: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<ProxyModel[]> {
  const env = options.env ?? process.env;
  const baseUrl = cliproxyBaseUrl(route.baseUrl);
  const keyEnv = route.apiKeyEnv ?? CLIPROXY_KEY_ENV;
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(`${baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${env[keyEnv] || CLIPROXY_PLACEHOLDER_KEY}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not reach CLIProxyAPI at ${baseUrl} (${cause}). Start it, or pass --ai-base-url if it runs somewhere else.`,
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `CLIProxyAPI at ${baseUrl} rejected the key (HTTP ${response.status}). Set ${keyEnv} to one of the api-keys in its config.`,
    );
  }
  if (!response.ok) {
    throw new Error(`CLIProxyAPI at ${baseUrl} returned HTTP ${response.status} for /v1/models`);
  }
  const payload = (await response.json().catch(() => undefined)) as { data?: unknown } | undefined;
  if (!Array.isArray(payload?.data)) {
    throw new Error(`${baseUrl}/v1/models did not return a model list. Is that CLIProxyAPI?`);
  }
  const models = (payload.data as Record<string, unknown>[])
    .filter((entry) => typeof entry?.id === "string" && canReview(entry.id))
    .map(
      (entry): ProxyModel => ({
        id: entry.id as string,
        ...(typeof entry.owned_by === "string" ? { ownedBy: entry.owned_by } : {}),
        ...(typeof entry.created === "number" ? { created: entry.created } : {}),
      }),
    )
    .sort(
      (left, right) =>
        (right.created ?? 0) - (left.created ?? 0) ||
        left.id.localeCompare(right.id, "en", { numeric: true }),
    );
  if (models.length === 0) {
    throw new Error(
      `CLIProxyAPI at ${baseUrl} lists no usable models. Log in to a provider in the proxy first.`,
    );
  }
  return models;
}
