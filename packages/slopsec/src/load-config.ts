import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { SlopsecConfig } from "@slopsec/core";
import { setLoadedConfig } from "@slopsec/core";
import { createJiti } from "jiti";

const CONFIG_FILENAMES = [
  "slopsec.config.ts",
  "slopsec.config.mjs",
  "slopsec.config.js",
  "slopsec.config.cjs",
];

/** The config file directly inside `dir`, if there is one. */
export function findConfigIn(dir: string): string | undefined {
  return CONFIG_FILENAMES.map((name) => path.join(dir, name)).find((file) => fs.existsSync(file));
}

/** Walk up from `start` looking for any of the supported config filenames. */
export function findConfigFile(start: string): string | undefined {
  let dir = path.resolve(start);
  while (true) {
    const file = findConfigIn(dir);
    if (file) return file;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Discover and load `slopsec.config.{ts,mjs,js,cjs}` starting from `cwd`.
 * Returns `undefined` if no config file is present (operating in default mode).
 *
 * On success, also calls `setLoadedConfig` so `getRegistry()` / `getConfig()`
 * return the merged state to the rest of the CLI.
 */
export async function loadConfig(
  cwd: string = process.cwd(),
): Promise<{ config: SlopsecConfig; path: string } | undefined> {
  const file = findConfigFile(cwd);
  if (!file) return undefined;

  const ext = path.extname(file);
  let mod: { default?: SlopsecConfig } | SlopsecConfig;
  try {
    if (ext === ".ts" || ext === ".cjs") {
      const jiti = createJiti(import.meta.url, { interopDefault: true });
      mod = (await jiti.import(file)) as { default?: SlopsecConfig } | SlopsecConfig;
    } else {
      mod = (await import(pathToFileURL(file).href)) as { default?: SlopsecConfig };
    }
  } catch (err) {
    // The config file exists but its imports can't resolve (most often
    // because the workspace hasn't been `pnpm install`-ed yet). Don't
    // hard-fail — let workspace-management commands like `init-project`
    // run. Commands that need the loaded config (scan, process, etc.)
    // will error on their own when `findProject` returns undefined.
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[slopsec] could not load ${file}: ${msg}`);
    console.error(
      `[slopsec]   Run \`npm install\` (or pnpm or bun) to install dependencies, then retry.`,
    );
    return undefined;
  }

  const config: SlopsecConfig | undefined =
    (mod as { default?: SlopsecConfig }).default ?? (mod as SlopsecConfig);

  if (!config || !Array.isArray(config.projects)) {
    throw new Error(
      `${file}: config must export a default with at least a "projects" array. Use defineConfig() from "slopsec/config" for type help.`,
    );
  }

  setLoadedConfig(config, file);
  return { config, path: file };
}
