import { defineConfig, setLoadedConfig } from "@slopsec/core";
import { afterEach, describe, expect, it } from "vitest";
import { defaultModelForAgent } from "../agent-defaults.js";

describe("defaultModelForAgent", () => {
  afterEach(() => setLoadedConfig(defineConfig({ projects: [] })));

  it("returns the backend-specific default models", () => {
    expect(defaultModelForAgent("codex")).toBe("gpt-6.3-astra");
    expect(defaultModelForAgent("pi")).toBe("zai/glm-5.2");
    expect(defaultModelForAgent("claude-agent-sdk")).toBe("claude-opus-5-6");
  });

  it("uses the model persisted for the configured harness", () => {
    setLoadedConfig(
      defineConfig({ projects: [], defaultAgent: "pi", defaultModel: "xai/grok-4.5" }),
    );
    expect(defaultModelForAgent("pi")).toBe("xai/grok-4.5");
    expect(defaultModelForAgent("codex")).toBe("gpt-6.3-astra");
  });
});
