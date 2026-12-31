import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureWorkspaceInstall, selectPackageManager } from "../setup/install.js";

describe("setup package-manager selection", () => {
  it("falls back to npm when a preferred pnpm is unavailable", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-install-"));
    fs.writeFileSync(
      path.join(workspace, "package.json"),
      JSON.stringify({ packageManager: "pnpm@9.15.4" }),
    );
    expect(selectPackageManager(workspace, undefined, (name) => name === "npm")).toBe("npm");
  });

  it("reports an unavailable explicitly selected package manager", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-install-"));
    expect(() => selectPackageManager(workspace, "pnpm", () => false)).toThrow(
      "Requested package manager pnpm is not available on PATH",
    );
  });
});

describe("--skip-install", () => {
  it("accepts dependencies that exist and rejects missing ones", async () => {
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-install-"));
    // The coordinator forces an install until one has completed.
    const install = () =>
      ensureWorkspaceInstall({
        workspaceDir,
        packageManager: "npm",
        skipInstall: true,
        force: true,
      });
    await expect(install()).rejects.toThrow(/node_modules\/slopsec is missing/);

    const installed = path.join(workspaceDir, "node_modules", "slopsec");
    fs.mkdirSync(path.join(installed, "dist"), { recursive: true });
    fs.writeFileSync(path.join(installed, "package.json"), '{"version":"1.2.3"}');
    fs.writeFileSync(path.join(installed, "dist", "cli.mjs"), "");
    fs.writeFileSync(path.join(installed, "dist", "config.mjs"), "");
    await expect(install()).resolves.toMatchObject({ version: "1.2.3", installed: false });
  });
});
