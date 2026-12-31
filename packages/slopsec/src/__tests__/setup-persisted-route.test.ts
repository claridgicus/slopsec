import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { persistedModelRoute } from "../setup/persisted-route.js";
import {
  persistWorkspaceConfigRoute,
  readWorkspaceConfigRoute,
} from "../setup/workspace-config.js";

const LOCAL = { mode: "local" as const, provider: "local" };

function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-route-"));
  fs.writeFileSync(
    path.join(dir, "slopsec.config.ts"),
    "export default defineConfig({\n  projects: [],\n});\n",
  );
  return dir;
}

function writeConnectionCheckpoint(dir: string, projectId: string, route: unknown): void {
  const setupDir = path.join(dir, "data", projectId, "setup");
  fs.mkdirSync(setupDir, { recursive: true });
  fs.writeFileSync(
    path.join(setupDir, "setup-state.json"),
    JSON.stringify({
      version: 1,
      projectId,
      targetRoot: dir,
      phases: {},
      agent: { type: "claude-agent-sdk", model: "claude-opus-5" },
      connection: { route },
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
}

describe("persistedModelRoute", () => {
  it("reuses a local route persisted before the login checkpoint", () => {
    const dir = workspace();
    persistWorkspaceConfigRoute(dir, LOCAL);

    expect(readWorkspaceConfigRoute(dir)).toEqual(LOCAL);
    expect(persistedModelRoute(dir, "app")).toEqual(LOCAL);
  });

  it("prefers the login checkpoint over the config route", () => {
    const dir = workspace();
    persistWorkspaceConfigRoute(dir, LOCAL);
    writeConnectionCheckpoint(dir, "app", { mode: "gateway", provider: "vercel" });

    expect(persistedModelRoute(dir, "app")).toEqual({ mode: "gateway", provider: "vercel" });
  });

  it("returns undefined when no route was recorded", () => {
    const dir = workspace();

    expect(readWorkspaceConfigRoute(dir)).toBeUndefined();
    expect(persistedModelRoute(dir, "app")).toBeUndefined();
    expect(persistedModelRoute(path.join(dir, "missing"), "app")).toBeUndefined();
  });

  it("ignores an unparseable route line", () => {
    const dir = workspace();
    persistWorkspaceConfigRoute(dir, LOCAL);
    const file = path.join(dir, "slopsec.config.ts");
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, "utf8")
        .replace(/ai: .*<slopsec:model-route>/, "ai: local, // <slopsec:model-route>"),
    );

    expect(readWorkspaceConfigRoute(dir)).toBeUndefined();
  });
});
