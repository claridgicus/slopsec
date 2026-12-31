import { defaultConcurrency, type Severity } from "@slopsec/core";
import { RunPool, revalidate } from "@slopsec/processor";
import { buildAgentConfig } from "../agent-config.js";
import { resolveDefaultModel } from "../agent-defaults.js";
import { focusLogger, resolveScannedFocuses } from "../focus.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";
import { applyConfiguredModelRoute, assertAgentCredential } from "../preflight.js";
import { progressLogger } from "../progress-log.js";
import { renderQuotaMessage } from "../quota-message.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { resolveProjectId } from "../resolve-project-id.js";

function parseCsv(v: string | undefined): string[] | undefined {
  if (!v) return undefined;
  const parts = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

export async function revalidateCommand(opts: {
  projectId?: string;
  focus?: string;
  runId?: string;
  agent?: string;
  model?: string;
  maxTurns?: number;
  thinkingLevel?: string;
  aiProvider?: string;
  aiBaseUrl?: string;
  aiApiKeyEnv?: string;
  aiHeader?: string[];
  minSeverity?: string;
  force?: boolean;
  limit?: number;
  concurrency?: number;
  batchSize?: number;
  filter?: string;
  root?: string;
  manifest?: string;
  onlyCategories?: string;
  skipCategories?: string;
}) {
  const focuses = resolveScannedFocuses(resolveProjectId(opts.projectId), opts.focus);
  const { baseId } = focuses[0];
  if (focuses.length > 1 && (opts.runId || opts.manifest)) {
    throw new Error("--run-id and --manifest work with one focus. Pass --focus <name>.");
  }
  const names = focuses.map(({ focus }) => focus).join(",");
  const agentType = resolveAgentType(opts.agent);
  const minSeverity = opts.minSeverity as Severity | undefined;
  const onlyCategories = parseCsv(opts.onlyCategories);
  const skipCategories = parseCsv(opts.skipCategories);

  const resolvedRoute =
    !opts.aiApiKeyEnv && !opts.aiBaseUrl ? await applyConfiguredModelRoute(agentType) : undefined;
  const model = opts.model ?? (await resolveDefaultModel(agentType, resolvedRoute?.route));
  const agentConfig = buildAgentConfig({
    ...opts,
    agentType,
    model,
    modelRoute: resolvedRoute?.route,
  });
  if (!resolvedRoute) assertAgentCredential(agentType, { aiApiKeyEnv: opts.aiApiKeyEnv });

  console.log(`${BOLD}Revalidating${RESET} findings for project ${BOLD}${baseId}${RESET}`);
  console.log(`  Focus: ${names}`);
  console.log(`  Agent: ${agentType} (${model})`);
  if (minSeverity) console.log(`  Min severity: ${minSeverity}`);
  if (opts.force) console.log(`  ${YELLOW}Force re-checking all findings${RESET}`);
  if (opts.filter) console.log(`  Filter: ${opts.filter}`);
  if (onlyCategories) console.log(`  Only categories: ${onlyCategories.join(", ")}`);
  if (skipCategories) console.log(`  Skip categories: ${skipCategories.join(", ")}`);
  console.log();

  const pool = new RunPool({ concurrency: opts.concurrency ?? defaultConcurrency() });
  const many = focuses.length > 1;
  const settled = await Promise.allSettled(
    focuses.map(({ projectId, focus }) =>
      revalidate({
        projectId,
        runId: opts.runId,
        agentType,
        config: agentConfig,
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
        onProgress: progressLogger(focusLogger(focus, many)),
      }),
    ),
  );

  let failed = false;
  console.log();
  for (const [i, outcome] of settled.entries()) {
    const { focus, projectId } = focuses[i];
    const log = focusLogger(focus, many);
    if (outcome.status === "rejected") {
      if (!many) throw outcome.reason;
      failed = true;
      log(
        `${RED}Failed: ${outcome.reason instanceof Error ? outcome.reason.message : outcome.reason}${RESET}`,
      );
      continue;
    }
    if (printResult(outcome.value, projectId, log, opts.force)) failed = true;
  }

  // Every focus uses the same credential, so one message covers them all.
  if (pool.quotaExhausted) {
    console.log(
      renderQuotaMessage({
        source: pool.quotaExhausted.source,
        rawMessage: pool.quotaExhausted.rawMessage,
        command: "revalidate",
        projectId: baseId,
        focus: names,
      }),
    );
    failed = true;
  }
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
