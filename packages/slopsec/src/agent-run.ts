import { defaultConcurrency } from "@slopsec/core";
import { RunPool } from "@slopsec/processor";
import { buildAgentConfig } from "./agent-config.js";
import { resolveDefaultModel } from "./agent-defaults.js";
import { focusLogger, type ResolvedFocus } from "./focus.js";
import { RED, RESET } from "./formatters.js";
import { applyConfiguredModelRoute, assertAgentCredential } from "./preflight.js";
import { progressLogger } from "./progress-log.js";
import { renderQuotaMessage } from "./quota-message.js";
import { resolveAgentType } from "./resolve-agent-type.js";

export interface AgentOptions {
  agent?: string;
  model?: string;
  maxTurns?: number;
  thinkingLevel?: string;
  aiProvider?: string;
  aiBaseUrl?: string;
  aiApiKeyEnv?: string;
  aiHeader?: string[];
}

export function parseCsv(v: string | undefined): string[] | undefined {
  if (!v) return undefined;
  const parts = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

/** `--concurrency` is the total for the run, however many focuses share it. */
export function createPool(concurrency: number | undefined): RunPool {
  return new RunPool({ concurrency: concurrency ?? defaultConcurrency() });
}

export async function resolveAgent(opts: AgentOptions) {
  const agentType = resolveAgentType(opts.agent);
  const resolvedRoute =
    !opts.aiApiKeyEnv && !opts.aiBaseUrl ? await applyConfiguredModelRoute(agentType) : undefined;
  const model = opts.model ?? (await resolveDefaultModel(agentType, resolvedRoute?.route));
  const config = buildAgentConfig({ ...opts, agentType, model, modelRoute: resolvedRoute?.route });
  if (!resolvedRoute) assertAgentCredential(agentType, { aiApiKeyEnv: opts.aiApiKeyEnv });
  return { agentType, model, config };
}

export type StartFocus<R> = (
  focus: ResolvedFocus,
  onProgress: ReturnType<typeof progressLogger>,
) => Promise<R>;

/** Run every focus at once. One failing focus doesn't stop the others. */
export async function runFocuses<R>(params: {
  command: "process" | "revalidate";
  focuses: ResolvedFocus[];
  pool: RunPool;
  start: StartFocus<R>;
  /** Print one focus's result and return whether the command should fail because of it. */
  printResult: (result: R, focus: ResolvedFocus, log: (line?: string) => void) => boolean;
}): Promise<{ runs: { focus: ResolvedFocus; result: R }[]; failed: boolean }> {
  const { command, focuses, pool, start, printResult } = params;
  const many = focuses.length > 1;
  const settled = await Promise.allSettled(
    focuses.map((focus) => start(focus, progressLogger(focusLogger(focus.focus, many)))),
  );
  const runs: { focus: ResolvedFocus; result: R }[] = [];
  let failed = false;
  console.log();
  for (const [i, outcome] of settled.entries()) {
    const focus = focuses[i];
    const log = focusLogger(focus.focus, many);
    if (outcome.status === "rejected") {
      if (!many) throw outcome.reason;
      failed = true;
      log(
        `${RED}Failed: ${outcome.reason instanceof Error ? outcome.reason.message : outcome.reason}${RESET}`,
      );
      continue;
    }
    runs.push({ focus, result: outcome.value });
    if (printResult(outcome.value, focus, log)) failed = true;
  }

  // Every focus uses the same credential, so one message covers them all.
  if (pool.quotaExhausted) {
    console.log(
      renderQuotaMessage({
        ...pool.quotaExhausted,
        command,
        projectId: focuses[0].baseId,
        focus: focuses.map(({ focus }) => focus).join(","),
      }),
    );
    failed = true;
  }
  return { runs, failed };
}
