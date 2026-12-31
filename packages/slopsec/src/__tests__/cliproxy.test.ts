import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setLoadedConfig } from "@slopsec/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAgentConfig } from "../agent-config.js";
import { DEFAULT_MODEL_ROUTE, fetchProxyModels } from "../auth/cliproxy.js";
import { ensureConnectedWorkspace } from "../auth/ensure-connected-workspace.js";
import { groupProxyModels, resolveLatestModel, resolveModelProfile } from "../auth/model-picker.js";
import { applyResolvedModelRoute, resolveModelRoute } from "../auth/model-route.js";
import { applyConfiguredModelRoute } from "../preflight.js";
import { saveModelSelection } from "../setup/workspace-config.js";

const LISTED = [
  { id: "gemini-3-flash", owned_by: "antigravity" },
  { id: "gpt-5.6-sol", owned_by: "openai", created: 100 },
  { id: "claude-sonnet-4-6", owned_by: "anthropic", created: 50 },
  { id: "claude-opus-5-6", owned_by: "anthropic", created: 200 },
  { id: "codex-gpt-5.6-sol", owned_by: "openai", created: 100 },
  { id: "codex-auto-review", owned_by: "openai", created: 150 },
  { id: "gpt-image-2", owned_by: "openai", created: 70 },
  { id: "gemini-3.1-flash-image", owned_by: "antigravity" },
];

/** Answers for the proxy; anything else, such as the benchmark, is offline. */
function proxyFetch(data: unknown = LISTED, status = 200) {
  return vi.fn(async (url: string | URL | Request) => {
    if (!String(url).startsWith("http://127.0.0.1:8317/")) throw new Error("offline");
    return new Response(JSON.stringify({ object: "list", data }), { status });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

afterEach(() => setLoadedConfig({ projects: [] }));

describe("fetchProxyModels", () => {
  it("lists review-capable models, newest first", async () => {
    const models = await fetchProxyModels(DEFAULT_MODEL_ROUTE, {
      env: {},
      fetchImpl: proxyFetch(),
    });
    expect(models.map((model) => model.id)).toEqual([
      "claude-opus-5-6",
      "codex-gpt-5.6-sol",
      "gpt-5.6-sol",
      "claude-sonnet-4-6",
      "gemini-3-flash",
    ]);
  });

  it("sends the configured key", async () => {
    const fetchImpl = proxyFetch();
    await fetchProxyModels(
      { ...DEFAULT_MODEL_ROUTE, apiKeyEnv: "MY_PROXY_KEY" },
      { env: { MY_PROXY_KEY: "k1" }, fetchImpl },
    );
    expect(fetchImpl.mock.calls[0][1].headers.authorization).toBe("Bearer k1");
  });

  it("explains an unreachable proxy, a rejected key, and an empty list", async () => {
    const down = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const get = (fetchImpl: typeof fetch) =>
      fetchProxyModels(DEFAULT_MODEL_ROUTE, { env: {}, fetchImpl });
    await expect(get(down)).rejects.toThrow(/Could not reach CLIProxyAPI at http:\/\/127/);
    await expect(get(proxyFetch([], 401))).rejects.toThrow(/Set CLIPROXY_API_KEY/);
    await expect(get(proxyFetch([]))).rejects.toThrow(/no usable models/);
  });
});

describe("choosing a proxy model", () => {
  it("groups models by agent and lets Pi use all of them", async () => {
    const models = await fetchProxyModels(DEFAULT_MODEL_ROUTE, {
      env: {},
      fetchImpl: proxyFetch(),
    });
    const ids = (agent?: string) =>
      groupProxyModels(models, agent).map((group) => [group.agent, group.models.length]);
    expect(ids()).toEqual([
      ["claude", 2],
      ["codex", 2],
      ["pi", 1],
    ]);
    expect(ids("claude-agent-sdk")).toEqual([["claude", 2]]);
    expect(ids("pi")).toEqual([["pi", 5]]);
  });

  it("only resolves a profile to a model the proxy offers", async () => {
    const pick = (fetchImpl: typeof fetch) =>
      resolveModelProfile({ profile: "budget", route: DEFAULT_MODEL_ROUTE, fetchImpl });
    // The cheapest benchmarked models overall are Pi models the proxy lacks.
    await expect(pick(proxyFetch())).resolves.toMatchObject({
      agent: "codex",
      model: "gpt-5.6-sol",
      relativePrice: 1,
    });
    await expect(pick(proxyFetch([{ id: "unranked" }]))).rejects.toThrow(/slopsec models --list/);
  });
});

describe("newest proxy model", () => {
  const latest = (data: unknown, agent?: string) =>
    resolveLatestModel({ route: DEFAULT_MODEL_ROUTE, agent, fetchImpl: proxyFetch(data) });

  it("is the default for each agent", async () => {
    await expect(latest(LISTED)).resolves.toMatchObject({
      agent: "claude",
      model: "claude-opus-5-6",
    });
    await expect(
      latest([...LISTED, { id: "gpt-9", created: 900 }], "codex"),
    ).resolves.toMatchObject({ agent: "codex", model: "gpt-9" });
  });

  it("prefers Opus over a newer Haiku", async () => {
    await expect(
      latest([...LISTED, { id: "claude-haiku-9", created: 900 }]),
    ).resolves.toMatchObject({ model: "claude-opus-5-6" });
  });

  it("falls back to the built-in newest models on other routes", async () => {
    const route = { mode: "local", provider: "local" } as const;
    await expect(resolveLatestModel({ route, agent: "codex" })).resolves.toMatchObject({
      model: "gpt-6.3-astra",
    });
  });
});

describe("proxy route", () => {
  it("points each agent at the proxy", async () => {
    const environment = async (agentType: string) =>
      (await resolveModelRoute(DEFAULT_MODEL_ROUTE, { agentType, env: {} })).environment;
    expect(await environment("claude-agent-sdk")).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "cliproxy",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8317",
    });
    expect(await environment("codex")).toMatchObject({
      OPENAI_API_KEY: "cliproxy",
      OPENAI_BASE_URL: "http://127.0.0.1:8317/v1",
    });
    expect(await environment("pi")).toEqual({ CLIPROXY_API_KEY: "cliproxy" });
    expect(
      buildAgentConfig({
        agentType: "pi",
        model: "gemini-3-flash",
        modelRoute: DEFAULT_MODEL_ROUTE,
      }),
    ).toMatchObject({
      aiProxy: true,
      aiProvider: "cliproxy",
      aiBaseUrl: "http://127.0.0.1:8317",
      aiApiKeyEnv: "CLIPROXY_API_KEY",
    });
  });

  it("does not leave a real Anthropic key in the environment", async () => {
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "real" };
    applyResolvedModelRoute(
      await resolveModelRoute(DEFAULT_MODEL_ROUTE, { agentType: "claude-agent-sdk", env }),
      env,
    );
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("connects without a Vercel project", async () => {
    const verifyModelRoute = vi.fn(async () => undefined);
    const result = await ensureConnectedWorkspace({
      workspaceDir: "/workspace",
      interactive: false,
      modelRoute: DEFAULT_MODEL_ROUTE,
      agentTypes: ["codex"],
      env: {},
      dependencies: {
        ensureLink: async () => {
          throw new Error("must not link");
        },
        verifyModelRoute,
      },
    });
    expect(verifyModelRoute).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ modelRouteVerified: true, sandboxReady: false });
  });

  it("refuses sandbox runs, which can't reach this machine", async () => {
    setLoadedConfig({ projects: [], ai: { mode: "proxy", provider: "cliproxy" } });
    await expect(applyConfiguredModelRoute("codex", {}, { inSandbox: true })).rejects.toThrow(
      /can't use CLIProxyAPI/,
    );
  });
});

describe("saveModelSelection", () => {
  const selection = {
    route: DEFAULT_MODEL_ROUTE,
    agentType: "codex",
    model: "gpt-5.6-sol",
    thinkingLevel: "high",
  };
  function config(source: string): string {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-models-")), "c.ts");
    fs.writeFileSync(file, source);
    return file;
  }

  it("adds the settings once and replaces them on the next save", () => {
    const file = config("export default defineConfig({\n  projects: [],\n});\n");
    saveModelSelection(file, selection);
    saveModelSelection(file, { ...selection, model: "gpt-6-sol" });
    const saved = fs.readFileSync(file, "utf8");
    expect(saved.match(/defaultModel:/g)).toHaveLength(1);
    expect(saved).toContain('defaultModel: "gpt-6-sol"');
    expect(saved).toContain('"mode":"proxy"');
    expect(saved).not.toContain("generatedMatchersPlugin");
  });

  it("leaves hand-written model settings alone", () => {
    const source = 'export default defineConfig({\n  defaultModel: "mine",\n  projects: [],\n});\n';
    const file = config(source);
    expect(() => saveModelSelection(file, selection)).toThrow(/was not changed/);
    expect(fs.readFileSync(file, "utf8")).toBe(source);
  });
});
