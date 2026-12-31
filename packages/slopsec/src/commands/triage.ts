import { defaultConcurrency, LATEST_MODELS, type Severity } from "@slopsec/core";
import { RunPool, triage } from "@slopsec/processor";
import { focusLogger, resolveScannedFocuses } from "../focus.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";
import { applyConfiguredModelRoute, assertAgentCredential } from "../preflight.js";
import { resolveProjectId } from "../resolve-project-id.js";

export async function triageCommand(opts: {
  projectId?: string;
  focus?: string;
  severity?: string;
  force?: boolean;
  limit?: number;
  concurrency?: number;
  model?: string;
}) {
  const focuses = resolveScannedFocuses(resolveProjectId(opts.projectId), opts.focus);
  const severity = opts.severity as Severity | undefined;
  const model = opts.model ?? LATEST_MODELS.triage;

  // Triage uses Anthropic directly — no codex path here.
  await applyConfiguredModelRoute("claude-agent-sdk");
  assertAgentCredential("claude-agent-sdk");

  console.log(
    `${BOLD}Triaging${RESET} ${severity ?? "all"} findings for project ${BOLD}${focuses[0].baseId}${RESET}`,
  );
  console.log(`  Model: ${model} (lightweight — no code reading)`);
  if (opts.force) console.log(`  ${YELLOW}Force re-triaging already-triaged findings${RESET}`);
  console.log();

  const pool = new RunPool({ concurrency: opts.concurrency ?? defaultConcurrency() });
  const many = focuses.length > 1;
  const results = await Promise.all(
    focuses.map(({ projectId, focus }) => {
      const log = focusLogger(focus, many);
      return triage({
        projectId,
        severity,
        force: opts.force,
        limit: opts.limit,
        pool,
        model,
        onProgress: (progress) => log(`${DIM}${progress.message}${RESET}`),
      });
    }),
  );

  console.log();
  for (const [i, result] of results.entries()) {
    focusLogger(
      focuses[i].focus,
      many,
    )(
      `${GREEN}Triage complete.${RESET}  ${RED}P0: ${result.p0}${RESET}  ${YELLOW}P1: ${result.p1}${RESET}  ${CYAN}P2: ${result.p2}${RESET}  ${DIM}skip: ${result.skip}${RESET}`,
    );
  }
}
