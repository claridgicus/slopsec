/** Shared by pipeline.test.ts and pipeline-sandbox.test.ts. */
import fs from "node:fs";
import path from "node:path";

interface PersistedRecord {
  filePath: string;
  findings: Array<{
    title: string;
    severity: string;
    revalidation?: { verdict: string; reasoning: string; runId: string };
  }>;
  analysisHistory: Array<{ agentType: string; runId: string }>;
}

export function readAllRecords(dir: string): PersistedRecord[] {
  const out: PersistedRecord[] = [];
  if (!fs.existsSync(dir)) return out;
  function walk(d: string) {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".json")) {
        out.push(JSON.parse(fs.readFileSync(p, "utf-8")));
      }
    }
  }
  walk(dir);
  return out;
}

/**
 * Inline stub-agent plugin. The bundled CLI loads `slopsec.config.ts`
 * via jiti, which can also load `.ts` plugin files referenced from it.
 * We use a `.mjs` here to keep things simple — the plugin only needs
 * default-export of `{ name, agents: [...] }` matching `SlopsecPlugin`.
 *
 * The agent emits one HIGH finding per file in
 * investigate(), and one true-positive verdict per finding in
 * revalidate(). Mirrors the StubAgent in
 * packages/processor/src/__tests__/stub-agent.ts but rewritten as ESM
 * for the bundled-CLI loader.
 */
export const STUB_PLUGIN_SOURCE = `// stub-plugin.mjs — registers a deterministic agent named "stub"

const stub = {
  type: "stub",
  async *investigate(params) {
    yield { type: "started", message: "stub: starting" };
    return {
      results: params.batch.map((rec) => ({
        filePath: rec.filePath,
        findings: [{
              severity: "HIGH",
              category: "other-stub",
              title: \`stub finding for \${rec.filePath}\`,
              description: "stub investigation result",
              lineNumbers: [1],
              recommendation: "stub: fix it",
              confidence: "medium",
            }],
      })),
      meta: {
        durationMs: 1,
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
    };
  },
  async *revalidate(params) {
    yield { type: "started", message: "stub: revalidating" };
    return {
      verdicts: params.batch.flatMap((rec) =>
        rec.findings.map((f) => ({
          filePath: rec.filePath,
          title: f.title,
          verdict: "true-positive",
          reasoning: "stub: confirmed",
        })),
      ),
      meta: {
        durationMs: 1,
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
    };
  },
};

export default { name: "stub", agents: [stub] };
`;

/**
 * Patch the scaffolded `slopsec.config.ts` so it loads the stub plugin.
 * We add the import and a `plugins: [stubPlugin]` entry to the existing
 * `defineConfig({ … })` call without disturbing the projects-insert marker
 * (which init-project relies on for future appends).
 */
export function injectStubPlugin(configPath: string): void {
  const original = fs.readFileSync(configPath, "utf-8");
  const patched = original
    .replace(
      'import { defineConfig } from "slopsec/config";\n',
      'import { defineConfig } from "slopsec/config";\nimport stubPlugin from "./stub-plugin.mjs";\n',
    )
    .replace("defineConfig({", "defineConfig({\n  plugins: [stubPlugin],");
  if (!patched.includes("plugins: [stubPlugin]") || !patched.includes("./stub-plugin.mjs")) {
    throw new Error(`failed to patch ${configPath} — template format changed?`);
  }
  fs.writeFileSync(configPath, patched);
}
