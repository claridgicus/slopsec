import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSandboxEnv, resolveBrokeredCredentials } from "../sandbox/setup.js";

const TOUCHED_KEYS = [
  "AI_GATEWAY_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "MARTIAN_API_KEY",
] as const;

describe("credential brokering", () => {
  beforeEach(() => {
    for (const key of TOUCHED_KEYS) vi.stubEnv(key, undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("resolveBrokeredCredentials", () => {
    it("captures ANTHROPIC_AUTH_TOKEN without borrowing it for OpenAI off the codex path", () => {
      process.env.ANTHROPIC_AUTH_TOKEN = "vck_real";
      const c = resolveBrokeredCredentials("claude-agent-sdk");
      expect(c.anthropicToken).toBe("vck_real");
      expect(c.openaiToken).toBeUndefined();
    });

    it("falls back to ANTHROPIC token for OpenAI on the codex path", () => {
      process.env.ANTHROPIC_AUTH_TOKEN = "vck_real";
      const c = resolveBrokeredCredentials("codex");
      expect(c.openaiToken).toBe("vck_real");
    });

    it("prefers an explicit OPENAI_API_KEY over the anthropic fallback", () => {
      process.env.ANTHROPIC_AUTH_TOKEN = "vck_anthropic";
      process.env.OPENAI_API_KEY = "sk-explicit";
      const c = resolveBrokeredCredentials("codex");
      expect(c.openaiToken).toBe("sk-explicit");
    });

    it("captures AI_GATEWAY_API_KEY for the pi path", () => {
      process.env.AI_GATEWAY_API_KEY = "vck_pi";
      const c = resolveBrokeredCredentials("pi");
      expect(c.aiGatewayToken).toBe("vck_pi");
    });

    it("captures a custom API key env for the pi path", () => {
      process.env.MARTIAN_API_KEY = "martian-real";
      const c = resolveBrokeredCredentials("pi", { aiApiKeyEnv: "MARTIAN_API_KEY" });
      expect(c.customToken).toEqual({ envName: "MARTIAN_API_KEY", token: "martian-real" });
    });
  });

  describe("buildSandboxEnv (the env handed to Sandbox.create)", () => {
    it("supports an explicit provider-specific broker without exposing its value", () => {
      const credentials = resolveBrokeredCredentials("pi", {
        brokeredModelCredential: {
          host: "custom.example",
          placeholderEnv: "CUSTOM_KEY",
          header: { name: "x-api-key", value: "real-secret" },
        },
      });
      const env = buildSandboxEnv("pi", credentials);
      expect(env.CUSTOM_KEY).toBe("slopsec-sandbox-brokered-credential");
      expect(Object.values(env)).not.toContain("real-secret");
    });

    it("also sets the SDK-standard placeholder for a selected gateway broker", () => {
      const selected = {
        host: "ai-gateway.vercel.sh",
        placeholderEnv: "AI_GATEWAY_API_KEY",
        header: { name: "authorization", value: "Bearer real-secret" },
      };
      expect(buildSandboxEnv("codex", { selected })).toMatchObject({
        AI_GATEWAY_API_KEY: "slopsec-sandbox-brokered-credential",
        OPENAI_API_KEY: "slopsec-sandbox-brokered-credential",
      });
      expect(buildSandboxEnv("claude-agent-sdk", { selected })).toMatchObject({
        AI_GATEWAY_API_KEY: "slopsec-sandbox-brokered-credential",
        ANTHROPIC_AUTH_TOKEN: "slopsec-sandbox-brokered-credential",
        ANTHROPIC_API_KEY: "slopsec-sandbox-brokered-credential",
      });
    });

    const martian = {
      aiApiKeyEnv: "MARTIAN_API_KEY",
      aiBaseUrl: "https://api.withmartian.com/v1",
    };
    it.each([
      { agent: "claude-agent-sdk", key: "ANTHROPIC_AUTH_TOKEN", options: {} },
      { agent: "codex", key: "OPENAI_API_KEY", options: {} },
      { agent: "pi", key: "AI_GATEWAY_API_KEY", options: {} },
      { agent: "pi", key: "MARTIAN_API_KEY", options: martian },
    ])("hides the real $key from the $agent sandbox", ({ agent, key, options }) => {
      process.env[key] = "real-secret";
      const env = buildSandboxEnv(agent, resolveBrokeredCredentials(agent, options), options);
      expect(env[key]).toBe("slopsec-sandbox-brokered-credential");
      for (const value of Object.values(env)) expect(value).not.toContain("real-secret");
      if (options === martian) expect(env.SLOPSEC_PI_AI_BASE_URL).toBe(martian.aiBaseUrl);
    });

    it("omits the placeholder when the orchestrator has no token to broker", () => {
      // No ANTHROPIC_AUTH_TOKEN set — SDK should fail fast at init rather
      // than 401 from upstream after a brokered placeholder gets through.
      const credentials = resolveBrokeredCredentials("claude-agent-sdk");
      const env = buildSandboxEnv("claude-agent-sdk", credentials);
      expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    });

    it("preserves routing env (base URLs) so the agent knows where to send traffic", () => {
      process.env.ANTHROPIC_AUTH_TOKEN = "vck_real";
      process.env.ANTHROPIC_BASE_URL = "https://ai-gateway.vercel.sh";
      const credentials = resolveBrokeredCredentials("claude-agent-sdk");
      const env = buildSandboxEnv("claude-agent-sdk", credentials);

      // ANTHROPIC_BASE_URL gets rewritten to the local proxy by buildSandboxEnv
      // so the agent talks to the in-VM proxy. The original is exposed as
      // ANTHROPIC_UPSTREAM_BASE_URL for the proxy to forward to.
      expect(env.ANTHROPIC_UPSTREAM_BASE_URL).toBe("https://ai-gateway.vercel.sh");
      expect(env.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    });
  });
});
