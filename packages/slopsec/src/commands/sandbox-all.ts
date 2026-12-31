import { readProjectConfig } from "@slopsec/core";
import { discoverProjects } from "../discover-projects.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";
import {
  applyConfiguredModelRoute,
  assertAgentCredential,
  assertSandboxCredential,
} from "../preflight.js";
import { createSpawnLimiter, orchestrate } from "../sandbox/orchestrator.js";
import { partitionFiles } from "../sandbox/partitioner.js";
import type { SandboxConfig, SandboxSubcommand } from "../sandbox/types.js";
import { buildConfig, DEFAULT_SPAWN_RATE, VALID_COMMANDS } from "./sandbox-process.js";

export async function sandboxAllCommand(
  subcommand: string,
  opts: {
    sandboxes?: number;
    vcpus?: number;
    timeout?: number;
    spawnRate?: number;
    args?: string[];
  },
) {
  if (!VALID_COMMANDS.includes(subcommand as SandboxSubcommand)) {
    console.error(`Unknown sandbox-all subcommand: ${subcommand}`);
    console.error(`Valid commands: ${VALID_COMMANDS.join(", ")}`);
    if (subcommand === "enrich") {
      console.error(
        `  enrich runs locally (git history + ownership lookups) and is not sandboxed.\n` +
          `  Run \`npx slopsec enrich --project-id <id>\` directly instead.`,
      );
    }
    process.exit(1);
  }
  const command = subcommand as SandboxSubcommand;
  const passthrough = opts.args ?? [];
  const totalSandboxes = opts.sandboxes ?? 10;
  // Shared by every project. The id and the sandbox count are set per project.
  const base = buildConfig(command, "", opts);
  const resolvedRoute =
    !base.aiApiKeyEnv && !base.aiBaseUrl
      ? await applyConfiguredModelRoute(base.agentType ?? "codex", process.env, { inSandbox: true })
      : undefined;

  // Same preflight as sandbox-process — fail fast before fanning out.
  assertSandboxCredential();
  if (!resolvedRoute) {
    assertAgentCredential(base.agentType, { inSandbox: true, aiApiKeyEnv: base.aiApiKeyEnv });
  }

  console.log(`${BOLD}Sandbox All${RESET} — ${CYAN}${command}${RESET}`);
  console.log(`  Total sandboxes: ${totalSandboxes}`);
  console.log(`  vCPUs per sandbox: ${base.vcpus}`);
  if (passthrough.length > 0) console.log(`  Passthrough: ${passthrough.join(" ")}`);
  console.log();

  // Discover projects and count eligible files
  const projects = discoverProjects();
  console.log(`Found ${projects.length} projects. Counting eligible files...`);

  const projectFiles: { projectId: string; files: number }[] = [];
  for (const projectId of projects) {
    try {
      readProjectConfig(projectId); // validate it exists
      const files = partitionFiles(projectId, 1, { ...base, limit: undefined }).totalFiles;
      if (files > 0) {
        projectFiles.push({ projectId, files });
        console.log(`  ${projectId}: ${files} files`);
      } else {
        console.log(`  ${DIM}${projectId}: 0 files (skipping)${RESET}`);
      }
    } catch {
      console.log(`  ${DIM}${projectId}: error reading config (skipping)${RESET}`);
    }
  }

  const totalFiles = projectFiles.reduce((s, p) => s + p.files, 0);
  if (totalFiles === 0) {
    console.log("\nNo eligible files across any project.");
    return;
  }

  // Sandbox runs are billed; "give every eligible project one sandbox" must
  // never push us past the user-supplied budget. If there are more eligible
  // projects than `--sandboxes`, take the top-N by file count and tell the
  // user what we dropped.
  if (projectFiles.length > totalSandboxes) {
    projectFiles.sort((a, b) => b.files - a.files);
    const kept = projectFiles.slice(0, totalSandboxes);
    const dropped = projectFiles.slice(totalSandboxes);
    console.log(
      `\n${YELLOW}Budget ${totalSandboxes} < ${projectFiles.length} eligible projects — dropping ${dropped.length}:${RESET}`,
    );
    for (const d of dropped) {
      console.log(`  ${DIM}${d.projectId}: ${d.files} files (skipped — raise --sandboxes)${RESET}`);
    }
    projectFiles.length = 0;
    projectFiles.push(...kept);
  }

  // Allocate sandboxes proportionally by file count (min 1 per project).
  // Invariant: sum(allocations[].sandboxes) === totalSandboxes; the
  // first-pass loop now consumes at most totalSandboxes seats because the
  // length cap above guarantees projectFiles.length <= totalSandboxes.
  const allocations: { projectId: string; sandboxes: number; files: number }[] = [];
  let remaining = totalSandboxes;

  // First pass: give each project at least 1
  for (const p of projectFiles) {
    allocations.push({ projectId: p.projectId, sandboxes: 1, files: p.files });
    remaining--;
  }

  // Second pass: give each remaining sandbox to the project with the most
  // files per sandbox.
  for (let i = 0; i < remaining; i++) {
    let worstIdx = 0;
    let worstRatio = 0;
    for (let j = 0; j < allocations.length; j++) {
      const ratio = allocations[j].files / allocations[j].sandboxes;
      if (ratio > worstRatio) {
        worstRatio = ratio;
        worstIdx = j;
      }
    }
    allocations[worstIdx].sandboxes++;
  }

  console.log(
    `\n${BOLD}Allocation:${RESET} ${totalFiles} files across ${totalSandboxes} sandboxes`,
  );
  for (const a of allocations) {
    const filesPerSandbox = Math.ceil(a.files / a.sandboxes);
    console.log(`  ${a.projectId}: ${a.sandboxes} sandbox(es) × ~${filesPerSandbox} files`);
  }
  console.log();

  const startTime = Date.now();
  const makeLogger = (projectId: string) => (msg: string) => {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    console.log(`${DIM}[${elapsed}s]${RESET} ${CYAN}[${projectId}]${RESET} ${msg}`);
  };

  // One schedule for every project, so the spawn rate applies to the whole
  // run rather than separately to each project.
  const spawnRate = opts.spawnRate ?? DEFAULT_SPAWN_RATE;
  const spawnLimiter =
    spawnRate > 0 && totalSandboxes > spawnRate ? createSpawnLimiter(spawnRate) : undefined;

  // Run all projects in parallel
  const promises = allocations.map(async (a) => {
    const config: SandboxConfig = {
      ...base,
      projectId: a.projectId,
      sandboxCount: a.sandboxes,
      limit: undefined,
      aiBaseUrl: base.aiBaseUrl ?? resolvedRoute?.route.baseUrl,
      brokeredModelCredential: resolvedRoute?.broker,
      // The shared limiter paces all projects; without one (small runs, or
      // --spawn-rate 0) each project starts its sandboxes at once.
      spawnRate: spawnLimiter ? spawnRate : 0,
      spawnLimiter,
    };

    try {
      const results = await orchestrate(config, makeLogger(a.projectId));
      const succeeded = results.filter((r) => r.success).length;
      const failed = results.filter((r) => !r.success).length;
      return { projectId: a.projectId, succeeded, failed, total: results.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      makeLogger(a.projectId)(`Fatal: ${msg}`);
      return { projectId: a.projectId, succeeded: 0, failed: a.sandboxes, total: a.sandboxes };
    }
  });

  const results = await Promise.all(promises);

  // Summary
  const elapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  console.log();
  console.log(`${BOLD}Results (${elapsed} min):${RESET}`);
  let totalSucceeded = 0;
  let totalFailed = 0;
  for (const r of results) {
    const icon = r.failed === 0 ? GREEN : r.succeeded === 0 ? RED : "";
    console.log(
      `  ${icon}${r.projectId}${RESET}: ${r.succeeded}/${r.total} sandboxes succeeded${r.failed > 0 ? `, ${r.failed} failed` : ""}`,
    );
    totalSucceeded += r.succeeded;
    totalFailed += r.failed;
  }
  console.log(
    `\n${BOLD}Total:${RESET} ${totalSucceeded} succeeded, ${totalFailed} failed across ${results.length} projects`,
  );
}
