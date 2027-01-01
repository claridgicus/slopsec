import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureProviderOverrides,
  createPiReadOnlyToolDefinitions,
  resolvePiModel,
} from "../agents/pi-sdk.js";

/**
 * Registry backed by a fresh ModelRuntime with no persisted auth and no
 * models.json, only pi's built-in provider catalogs.
 */
async function freshRegistry(): Promise<ModelRegistry> {
  const tmp = mkdtempSync(path.join(tmpdir(), "slopsec-pi-auth-"));
  const runtime = await ModelRuntime.create({
    authPath: path.join(tmp, "auth.json"),
    modelsPath: null,
  });
  return new ModelRegistry(runtime);
}

describe("Pi read-only tools", () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "slopsec-pi-root-"));
    outside = path.join(mkdtempSync(path.join(tmpdir(), "slopsec-pi-outside-")), "secret.txt");
    writeFileSync(path.join(root, "inside.ts"), "export const ok = true;\n");
    writeFileSync(outside, "do not read me\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(path.dirname(outside), { recursive: true, force: true });
  });

  function tool(name: string) {
    const found = createPiReadOnlyToolDefinitions(root).find((t) => t.name === name);
    if (!found) throw new Error(`missing tool ${name}`);
    return found as any;
  }

  it("allows reads inside the project root", async () => {
    const result = await tool("read").execute("read-1", { path: "inside.ts" });
    expect(result.content[0].text).toContain("export const ok");
  });

  it("rejects reads outside the project root", async () => {
    await expect(tool("read").execute("read-1", { path: outside })).rejects.toThrow(
      /Path escapes project root/,
    );
  });

  it("implements find without relying on external fd downloads", async () => {
    const result = await tool("find").execute("find-1", { pattern: "*.ts" });
    expect(result.content[0].text).toContain("inside.ts");
  });

  it.each([
    ["*.{ts,tsx}", ["app/[slug]/page.tsx", "inside.ts"]],
    ["[hi]nside.ts", ["inside.ts"]],
    ["app/[slug]/*.tsx", ["app/[slug]/page.tsx"]],
    ["**/page.tsx", ["app/[slug]/page.tsx"]],
    ["*.py", []],
  ])("finds files matching %s", async (pattern, expected) => {
    mkdirSync(path.join(root, "app", "[slug]"), { recursive: true });
    writeFileSync(path.join(root, "app", "[slug]", "page.tsx"), "export default null;\n");
    const result = await tool("find").execute("find-1", { pattern });
    const found = ["app/[slug]/page.tsx", "inside.ts"].filter((f) =>
      result.content[0].text.includes(f),
    );
    expect(found).toEqual(expected);
  });
});

describe("Pi model resolution", () => {
  const KEYS = [
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "ACME_MODEL_KEY",
  ] as const;
  const originalEnv = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

  afterEach(() => {
    for (const key of KEYS) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("registers any model name on a proxy provider", async () => {
    process.env.ACME_MODEL_KEY = "proxy-key";
    const registry = await freshRegistry();
    const model = resolvePiModel(registry, "gemini-9-unreleased", {
      aiProxy: true,
      aiProvider: "cliproxy",
      aiBaseUrl: "http://127.0.0.1:8317",
      aiApiKeyEnv: "ACME_MODEL_KEY",
    });
    expect(model).toMatchObject({
      provider: "cliproxy",
      id: "gemini-9-unreleased",
      api: "anthropic-messages",
      baseUrl: "http://127.0.0.1:8317",
    });
  });

  it("registers any model name on a custom provider and keeps its credential header", async () => {
    process.env.ACME_MODEL_KEY = "secret";
    const registry = await freshRegistry();
    const cfg = {
      aiProvider: "acme",
      aiBaseUrl: "https://models.acme.test/v1",
      aiApiKeyEnv: "ACME_MODEL_KEY",
      aiCredentialHeader: { name: "x-api-key", scheme: "raw" as const },
    };
    configureProviderOverrides(registry, cfg);
    expect(resolvePiModel(registry, "openai/gpt-5.5", cfg)).toMatchObject({
      provider: "acme",
      id: "openai/gpt-5.5",
      api: "openai-completions",
      baseUrl: "https://models.acme.test/v1",
    });
    expect(registry.getRegisteredProviderConfig("acme")).toMatchObject({
      headers: { "x-api-key": "secret" },
    });
  });

  it("resolves provider/model names, and bare names with a credential", async () => {
    const registry = await freshRegistry();
    expect(resolvePiModel(registry, "xai/grok-4.5", {})).toMatchObject({
      provider: "xai",
      id: "grok-4.5",
    });
    expect(() => resolvePiModel(registry, "acme/nonexistent-model-1", {})).toThrow(
      /Pi model not found: acme\/nonexistent-model-1/,
    );
    expect(() => resolvePiModel(registry, "grok-4.5", {})).toThrow(/Pi model not found/);
  });

  it("configures a persisted custom provider base URL and credential header", async () => {
    process.env.ACME_MODEL_KEY = "secret";
    const registry = await freshRegistry();
    configureProviderOverrides(registry, {
      aiProvider: "acme",
      aiBaseUrl: "https://models.acme.test/v1",
      aiApiKeyEnv: "ACME_MODEL_KEY",
      aiCredentialHeader: { name: "x-api-key", scheme: "raw" },
    });
    expect(registry.getRegisteredProviderConfig("acme")).toMatchObject({
      baseUrl: "https://models.acme.test/v1",
      headers: { "x-api-key": "secret" },
    });
  });
});
