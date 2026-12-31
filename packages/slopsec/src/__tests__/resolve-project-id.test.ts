import path from "node:path";
import { defineConfig, setLoadedConfig } from "@slopsec/core";
import { afterEach, describe, expect, it } from "vitest";
import { resolveProjectId, resolveProjectIdForDirect } from "../resolve-project-id.js";

describe("resolveProjectId", () => {
  afterEach(() => {
    setLoadedConfig(defineConfig({ projects: [] }));
  });

  it("returns the user-provided id when given", () => {
    setLoadedConfig(
      defineConfig({
        projects: [
          { id: "alpha", root: "/tmp/a" },
          { id: "beta", root: "/tmp/b" },
        ],
      }),
    );
    expect(resolveProjectId("beta")).toBe("beta");
    expect(resolveProjectId("anything")).toBe("anything");
  });

  it("auto-resolves to the only project when config has exactly one", () => {
    setLoadedConfig(defineConfig({ projects: [{ id: "lone", root: "/tmp/l" }] }));
    expect(resolveProjectId(undefined)).toBe("lone");
  });

  it("throws with all ids listed when config has multiple projects", () => {
    setLoadedConfig(
      defineConfig({
        projects: [
          { id: "alpha", root: "/a" },
          { id: "beta", root: "/b" },
          { id: "gamma", root: "/g" },
        ],
      }),
    );
    expect(() => resolveProjectId(undefined)).toThrow(/alpha, beta, gamma/);
    expect(() => resolveProjectId(undefined)).toThrow(/Pass --project-id/);
  });

  it("throws with init guidance when config has no projects", () => {
    setLoadedConfig(defineConfig({ projects: [] }));
    expect(() => resolveProjectId(undefined)).toThrow(/no projects found/);
    expect(() => resolveProjectId(undefined)).toThrow(/slopsec init/);
  });
});

describe("resolveProjectIdForDirect", () => {
  afterEach(() => {
    setLoadedConfig(defineConfig({ projects: [] }));
  });

  it("lets --root override the only project's declared root", () => {
    setLoadedConfig(defineConfig({ projects: [{ id: "app", root: "app" }] }), "/ws/c.ts");
    expect(resolveProjectIdForDirect(undefined, undefined)).toEqual({
      projectId: "app",
      rootPath: path.resolve("/ws/app"),
      autoCreated: false,
    });
    expect(resolveProjectIdForDirect(undefined, "/pr-checkout").rootPath).toBe(
      path.resolve("/pr-checkout"),
    );
  });
});
