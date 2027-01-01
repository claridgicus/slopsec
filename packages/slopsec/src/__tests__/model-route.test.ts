import { describe, expect, it, vi } from "vitest";
import {
  applyResolvedModelRoute,
  type ModelRoute,
  resolveModelRoute,
  verifyModelRouteWithFetch,
} from "../auth/model-route.js";

describe("resolveModelRoute", () => {
  it("refuses to resolve a local-subscription route ", async () => {
    await expect(
      resolveModelRoute({ mode: "local", provider: "local" }, { agentType: "codex", env: {} }),
    ).rejects.toThrow(/use the agent's own login/);
  });

  it("still rejects an explicitly selected route that is incompatible with the harness", async () => {
    await expect(
      resolveModelRoute(
        { mode: "direct", provider: "openai" },
        { agentType: "claude-agent-sdk", env: { OPENAI_API_KEY: "secret" } },
      ),
    ).rejects.toThrow(/not compatible with --agent claude/);
  });

  it("says what to do about a route that no longer exists", async () => {
    await expect(
      resolveModelRoute({ mode: "gateway", provider: "x" } as unknown as ModelRoute, {
        agentType: "codex",
        env: {},
      }),
    ).rejects.toThrow(/no "gateway" model route.*--model-auth proxy/);
  });

  it("does not fall back from a selected direct route to another key", async () => {
    await expect(
      resolveModelRoute(
        { mode: "direct", provider: "anthropic", apiKeyEnv: "MY_ANTHROPIC_KEY" },
        {
          agentType: "claude-agent-sdk",
          env: { ANTHROPIC_API_KEY: "must-not-win" },
        },
      ),
    ).rejects.toThrow(/MY_ANTHROPIC_KEY/);
  });

  it("supports a provider-specific raw custom header", async () => {
    const resolved = await resolveModelRoute(
      {
        mode: "custom",
        provider: "martian",
        apiKeyEnv: "MARTIAN_KEY",
        baseUrl: "https://api.martian.example/v1",
        credentialHeader: { name: "X-Api-Key", scheme: "raw" },
      },
      { agentType: "pi", env: { MARTIAN_KEY: "secret" } },
    );
    expect(resolved.header).toEqual({ name: "x-api-key", value: "secret" });
  });

  it("uses x-api-key for direct Anthropic credentials", async () => {
    const resolved = await resolveModelRoute(
      { mode: "direct", provider: "anthropic" },
      { agentType: "claude-agent-sdk", env: { ANTHROPIC_API_KEY: "sk-ant" } },
    );
    expect(resolved.environment.ANTHROPIC_API_KEY).toBe("sk-ant");
    expect(resolved.header).toEqual({ name: "x-api-key", value: "sk-ant" });
  });

  it("removes a stale bearer token for direct Anthropic", async () => {
    const env = {
      ANTHROPIC_API_KEY: "sk-ant",
      ANTHROPIC_AUTH_TOKEN: "stale-token",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8317",
    };
    const resolved = await resolveModelRoute(
      { mode: "direct", provider: "anthropic" },
      { agentType: "claude-agent-sdk", env },
    );
    applyResolvedModelRoute(resolved, env);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBe("https://api.anthropic.com");
  });

  it("rejects insecure custom endpoints", async () => {
    await expect(
      resolveModelRoute(
        {
          mode: "custom",
          provider: "x",
          apiKeyEnv: "X_KEY",
          baseUrl: "http://provider.example",
          credentialHeader: { name: "Authorization", scheme: "bearer" },
        },
        { agentType: "pi", env: { X_KEY: "secret" } },
      ),
    ).rejects.toThrow(/https/);
  });
});

describe("verifyModelRouteWithFetch", () => {
  it.each([
    [
      "anthropic",
      "https://proxy.example/anthropic/",
      "https://proxy.example/anthropic/v1/models?limit=1",
    ],
    ["openai", "https://proxy.example/openai/v1", "https://proxy.example/openai/v1/models"],
  ])("keeps the path of a custom %s base URL", async (provider, baseUrl, expected) => {
    const resolved = await resolveModelRoute(
      { mode: "direct", provider, apiKeyEnv: "KEY", baseUrl },
      { agentType: "pi", env: { KEY: "secret" } },
    );
    const fetchImpl = vi.fn(async (_url: URL) => new Response("{}"));
    await verifyModelRouteWithFetch(resolved, fetchImpl as unknown as typeof fetch);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(expected);
  });
});
