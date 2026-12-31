import { describe, expect, it } from "vitest";
import { hasModelRouteFlags, modelRouteFromCli } from "../setup/options.js";

describe("modelRouteFromCli", () => {
  it("defaults to CLIProxyAPI on this machine", () => {
    expect(modelRouteFromCli({})).toEqual({
      mode: "proxy",
      provider: "cliproxy",
      baseUrl: "http://127.0.0.1:8317",
    });
  });

  it("accepts another proxy address and key variable", () => {
    expect(
      modelRouteFromCli({ aiBaseUrl: "http://proxy.test:9000/v1/", aiApiKeyEnv: "MY_PROXY_KEY" }),
    ).toEqual({
      mode: "proxy",
      provider: "cliproxy",
      baseUrl: "http://proxy.test:9000",
      apiKeyEnv: "MY_PROXY_KEY",
    });
  });

  it("does not send direct-provider flags to the proxy when --model-auth is missing", () => {
    expect(() => modelRouteFromCli({ aiProvider: "openai", aiApiKeyEnv: "KEY" })).toThrow(
      /requires --model-auth direct or custom/,
    );
    expect(() => modelRouteFromCli({ aiCredentialHeader: "x-api-key" })).toThrow(
      /requires --model-auth custom/,
    );
    // Otherwise init and setup would never reach the check above.
    expect(hasModelRouteFlags({ aiCredentialHeader: "x-api-key" })).toBe(true);
    expect(hasModelRouteFlags({ agent: "codex" })).toBe(false);
  });

  it("supports the Vercel gateway", () => {
    expect(modelRouteFromCli({ modelAuth: "gateway" })).toEqual({
      mode: "gateway",
      provider: "vercel",
    });
  });

  it("supports local subscriptions with no credential wiring", () => {
    expect(modelRouteFromCli({ modelAuth: "local" })).toEqual({ mode: "local", provider: "local" });
  });

  it("supports a direct user-owned key", () => {
    expect(
      modelRouteFromCli({
        modelAuth: "direct",
        agent: "codex",
        aiApiKeyEnv: "MY_OPENAI_KEY",
      }),
    ).toEqual({
      mode: "direct",
      provider: "openai",
      apiKeyEnv: "MY_OPENAI_KEY",
      baseUrl: undefined,
    });
  });

  it("requires complete custom credential routing", () => {
    expect(() => modelRouteFromCli({ modelAuth: "custom", aiProvider: "acme" })).toThrow(
      /requires --ai-api-key-env/,
    );
    expect(
      modelRouteFromCli({
        modelAuth: "custom",
        aiProvider: "acme",
        aiApiKeyEnv: "ACME_KEY",
        aiBaseUrl: "https://models.example.test/v1",
        aiCredentialHeader: "x-api-key:raw",
      }),
    ).toEqual({
      mode: "custom",
      provider: "acme",
      apiKeyEnv: "ACME_KEY",
      baseUrl: "https://models.example.test/v1",
      credentialHeader: { name: "x-api-key", scheme: "raw" },
    });
  });

  it("defaults authorization to bearer and other custom headers to raw", () => {
    const base = {
      modelAuth: "custom" as const,
      aiProvider: "acme",
      aiApiKeyEnv: "ACME_KEY",
      aiBaseUrl: "https://models.example.test/v1",
    };
    expect(
      modelRouteFromCli({ ...base, aiCredentialHeader: "authorization" }).credentialHeader,
    ).toEqual({ name: "authorization", scheme: "bearer" });
    expect(
      modelRouteFromCli({ ...base, aiCredentialHeader: "x-api-key" }).credentialHeader,
    ).toEqual({ name: "x-api-key", scheme: "raw" });
  });
});
