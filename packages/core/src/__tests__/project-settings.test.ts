import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLoadedConfig } from "../config.js";
import { dataDir, getDataRoot } from "../paths.js";
import { readProjectSettings } from "../project-settings.js";
import { ensureProject } from "../run.js";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-settings-"));
  vi.stubEnv("SLOPSEC_DATA_ROOT", path.join(tmp, "data"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  setLoadedConfig({ projects: [] });
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(projectId: string, name: string, content: string): void {
  fs.mkdirSync(dataDir(projectId), { recursive: true });
  fs.writeFileSync(path.join(dataDir(projectId), name), content);
}

describe("readProjectSettings", () => {
  const declared = {
    id: "app",
    root: ".",
    infoMarkdown: "declared info",
    promptAppend: "declared append",
    priorityPaths: ["declared/"],
  };

  it("uses the base project's declaration for a focus", () => {
    setLoadedConfig({ projects: [declared] });
    ensureProject("app--slop", tmp, "slop");
    write("app--slop", "INFO.md", "file info");
    expect(readProjectSettings("app--slop")).toEqual({
      info: "declared info",
      promptAppend: "declared append",
      priorityPaths: ["declared/"],
      ignorePaths: [],
    });
  });

  it("lets config.json win field by field", () => {
    setLoadedConfig({ projects: [declared] });
    ensureProject("app--slop", tmp, "slop");
    write("app--slop", "config.json", JSON.stringify({ priorityPaths: ["file/"] }));
    expect(readProjectSettings("app--slop")).toMatchObject({
      promptAppend: "declared append",
      priorityPaths: ["file/"],
    });
  });

  it("reads INFO.md when nothing is declared", () => {
    write("app", "INFO.md", "file info");
    expect(readProjectSettings("app")).toMatchObject({ info: "file info", priorityPaths: [] });
  });

  it("names the file when config.json isn't valid JSON", () => {
    write("app", "config.json", "{");
    expect(() => readProjectSettings("app")).toThrow(/Invalid JSON in .*app.config\.json/);
  });
});

describe("getDataRoot", () => {
  it("resolves dataDir from the config file, and lets SLOPSEC_DATA_ROOT win", () => {
    setLoadedConfig({ projects: [], dataDir: "results" }, path.join(tmp, "slopsec.config.ts"));
    expect(getDataRoot()).toBe(path.join(tmp, "data"));
    vi.stubEnv("SLOPSEC_DATA_ROOT", "");
    expect(getDataRoot()).toBe(path.join(tmp, "results"));
    setLoadedConfig({ projects: [] });
    expect(getDataRoot()).toBe("data");
  });
});
