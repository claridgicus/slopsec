import type { Severity } from "@slopsec/core";
import { revalidate } from "@slopsec/processor";
import { type AgentOptions, createPool, parseCsv, resolveAgent, runFocuses } from "../agent-run.js";
import { resolveScannedFocuses } from "../focus.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";
import { resolveProjectId } from "../resolve-project-id.js";

interface RevalidateOptions extends AgentOptions {
  projectId?: string;
  focus?: string;
  runId?: string;
  minSeverity?: Severity;
  force?: boolean;
  limit?: number;
  concurrency?: number;
  batchSize?: number;
  filter?: string;
  root?: string;
  manifest?: string;
  onlyCategories?: string;
  skipCategories?: string;
}

export async function revalidateCommand(opts: RevalidateOptions) {
  const focuses = resolveScannedFocuses(resolveProjectId(opts.projectId), opts.focus);
  const { baseId } = focuses[0];
  if (focuses.length > 1 && (opts.runId || opts.manifest)) {
    throw new Error("--run-id and --manifest work with one focus. Pass --focus <name>.");
  }
  const names = focuses.map(({ focus }) => focus).join(",");
  const { minSeverity } = opts;
  const onlyCategories = parseCsv(opts.onlyCategories);
  const skipCategories = parseCsv(opts.skipCategories);

  const { agentType, model, config } = await resolveAgent(opts);

  console.log(`${BOLD}Revalidating${RESET} findings for project ${BOLD}${baseId}${RESET}`);
  console.log(`  Focus: ${names}`);
  console.log(`  Agent: ${agentType} (${model})`);
  if (minSeverity) console.log(`  Min severity: ${minSeverity}`);
  if (opts.force) console.log(`  ${YELLOW}Force re-checking all findings${RESET}`);
  if (opts.filter) console.log(`  Filter: ${opts.filter}`);
  if (onlyCategories) console.log(`  Only categories: ${onlyCategories.join(", ")}`);
  if (skipCategories) console.log(`  Skip categories: ${skipCategories.join(", ")}`);
  console.log();

  const pool = createPool(opts.concurrency);
  const { failed } = await runFocuses({
    command: "revalidate",
    focuses,
    pool,
    start: ({ projectId }, onProgress) =>
      revalidate({
        projectId,
        runId: opts.runId,
        agentType,
        config,
        minSeverity,
        force: opts.force,
        limit: opts.limit,
        pool,
        batchSize: opts.batchSize,
        filter: opts.filter,
        rootPathOverride: opts.root,
        manifestPath: opts.manifest,
        onlyCategories,
        skipCategories,
        onProgress,
      }),
    printResult: (result, { projectId }, log) => printResult(result, projectId, log, opts.force),
  });
  if (failed) process.exit(1);
}

/** Returns whether findings were left without a verdict. */
function printResult(
  result: Awaited<ReturnType<typeof revalidate>>,
  projectId: string,
  log: (line?: string) => void,
  force?: boolean,
): boolean {
  log(`${GREEN}Revalidation complete.${RESET} Run: ${BOLD}${result.runId}${RESET}`);
  const dupeStr =
    result.duplicates > 0 || result.duplicatesRejected > 0
      ? `  ${DIM}Dupe: ${result.duplicates}${result.duplicatesRejected ? ` (${result.duplicatesRejected} rejected)` : ""}${RESET}`
      : "";
  log(
    `  ${GREEN}TP: ${result.truePositives}${RESET}  ${RED}FP: ${result.falsePositives}${RESET}  ${CYAN}Fixed: ${result.fixed}${RESET}  ${YELLOW}Uncertain: ${result.uncertain}${RESET}${dupeStr}`,
  );
  log(`  ${DIM}Persisted ${result.revalidated}/${result.requested} requested verdicts${RESET}`);
  if (result.unresolved.length > 0) {
    log(
      `${RED}${result.unresolved.length} finding(s) did not receive a verdict after repair and split retries:${RESET}`,
    );
    for (const u of result.unresolved.slice(0, 20)) {
      log(`  ${RED}-${RESET} ${u.filePath} ${DIM}${u.findingId}${RESET} "${u.title}"`);
    }
    if (result.unresolved.length > 20) {
      log(`  ${DIM}… and ${result.unresolved.length - 20} more${RESET}`);
    }
    log(
      `  ${DIM}Raw responses + reconciliation diagnostics: data/${projectId}/revalidation/${result.runId}/${RESET}`,
    );
    return true;
  }
  if (result.revalidated === 0 && !force) {
    log(
      `  ${DIM}Tip: pass ${RESET}${BOLD}--force${RESET}${DIM} to revalidate findings again (e.g. after fixes).${RESET}`,
    );
  }
  return false;
}
