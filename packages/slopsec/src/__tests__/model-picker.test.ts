import { describe, expect, it } from "vitest";
import { inferModelHarness, resolveLatestModel } from "../auth/model-picker.js";

describe("model picker", () => {
  it("infers provider-prefixed OpenAI and Anthropic slugs before generic Pi slugs", () => {
    expect(inferModelHarness("openai/gpt-5.6-sol")).toBe("codex");
    expect(inferModelHarness("anthropic/claude-opus-5")).toBe("claude");
    expect(inferModelHarness("xai/grok-4.5")).toBe("pi");
  });

  it("asks for a model on a route that has no newest one", async () => {
    await expect(
      resolveLatestModel({ route: { mode: "custom", provider: "acme" } }),
    ).rejects.toThrow(/Pass --model/);
  });
});
