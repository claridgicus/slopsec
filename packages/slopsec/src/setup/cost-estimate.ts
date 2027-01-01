import { type FileRecord, loadAllFileRecords } from "@slopsec/core";
import type { ModelRoute } from "../auth/model-route.js";
import { resolveFocus } from "../focus.js";
import { BOLD, DIM, RESET } from "../formatters.js";
import { inWorkspace } from "./focus-prompt.js";

/**
 * Mean API price of reviewing one file, measured over 25,700 reviews in five
 * repositories. Predicting each repository from the other four was off by 21%
 * at most.
 */
const TYPICAL = { model: "claude-opus-5-6", label: "Claude Opus 5.6", thinkingLevel: "medium" };
const TYPICAL_USD_PER_FILE: Record<string, number> = {
  "compute-wins": 0.176,
  "tool-call-wins": 0.175,
  "agent-evals": 0.488,
  slop: 0.214,
  "cost-and-perf": 0.197,
  "useless-tests": 0.198,
  "ci-speed": 0.162,
};
const OTHER_GOAL_USD_PER_FILE = 0.2;
/** Fewer reviews than this say little about the next ones. */
const MIN_HISTORY = 20;

export interface CostEstimate {
  /** File reviews left to do. A file that two goals cover counts twice. */
  files: number;
  /** API price in US dollars. Missing when this model has no measurements. */
  usd?: number;
  /** What the same files would cost on the measured model, when `usd` is missing. */
  reference?: { model: string; thinkingLevel: string; usd: number };
}

export function estimateReviewCost(options: {
  projectId: string;
  workspaceDir: string;
  /** Files that each goal covers. */
  goals: Map<string, string[]>;
  /** Most files to review for each goal. */
  limit?: number;
  model: string;
  thinkingLevel?: string;
}): CostEstimate {
  const model = options.model.replace(/^anthropic\//, "");
  const measured = model === TYPICAL.model && options.thinkingLevel === TYPICAL.thinkingLevel;
  let files = 0;
  let typicalUsd = 0;
  let usd: number | undefined = 0;
  for (const [goal, paths] of options.goals) {
    const records = inWorkspace(options.workspaceDir, () =>
      loadAllFileRecords(resolveFocus(options.projectId, goal).projectId),
    );
    const reviewed = new Set(
      records.filter(({ status }) => status === "analyzed").map(({ filePath }) => filePath),
    );
    const left = paths.filter((file) => !reviewed.has(file)).length;
    const count = Math.min(left, options.limit ?? left);
    if (count === 0) continue;
    const typical = TYPICAL_USD_PER_FILE[goal] ?? OTHER_GOAL_USD_PER_FILE;
    const perFile =
      pastUsdPerFile(records, model, options.thinkingLevel) ?? (measured ? typical : undefined);
    files += count;
    typicalUsd += count * typical;
    usd = usd === undefined || perFile === undefined ? undefined : usd + count * perFile;
  }
  if (usd !== undefined) return { files, usd: cents(usd) };
  const { thinkingLevel } = TYPICAL;
  return { files, reference: { model: TYPICAL.model, thinkingLevel, usd: cents(typicalUsd) } };
}

function pastUsdPerFile(
  records: FileRecord[],
  model: string,
  thinkingLevel: string | undefined,
): number | undefined {
  const costs = records
    .flatMap(({ analysisHistory }) => analysisHistory)
    .filter(
      (entry) =>
        entry.phase !== "revalidate" &&
        entry.model.replace(/^anthropic\//, "") === model &&
        entry.modelConfig.thinkingLevel === thinkingLevel,
    )
    .flatMap(({ costUsd }) => (costUsd ? [costUsd] : []));
  if (costs.length < MIN_HISTORY) return undefined;
  return costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
}

const cents = (usd: number) => Math.round(usd * 100) / 100;

function billingNote(route: ModelRoute): string {
  if (route.mode === "local") {
    return "You're using your own claude or codex login. On a subscription, this counts toward your plan's limits instead of being billed.";
  }
  if (route.mode === "proxy") {
    return "CLIProxyAPI uses the accounts you logged in to. On a subscription, this counts toward your plan's limits instead of being billed.";
  }
  return `Your ${route.provider} account is billed for this.`;
}

export function costEstimateLines(
  estimate: CostEstimate,
  options: { model: string; thinkingLevel?: string; route: ModelRoute; maxCostUsd?: number },
): string[] {
  const { files, usd, reference } = estimate;
  const reviews = `${files.toLocaleString("en-US")} file ${files === 1 ? "review" : "reviews"}`;
  const on = `${options.model}${options.thinkingLevel ? `, ${options.thinkingLevel} thinking` : ""}`;
  const lines =
    usd !== undefined
      ? [
          `${BOLD}Approx. API usage: ~$${usd.toFixed(2)}${RESET} for ${reviews} (${on})`,
          `${DIM}The real figure is usually within 25% of this. Short runs vary more.${RESET}`,
        ]
      : [
          `${BOLD}Approx. API usage: unknown${RESET} for ${reviews} (${on})`,
          ...(reference
            ? [
                `${DIM}slopsec has no measurements for this model and thinking level yet. ${TYPICAL.label} at ${reference.thinkingLevel} would use ~$${reference.usd.toFixed(2)}.${RESET}`,
              ]
            : []),
        ];
  lines.push(`${DIM}${billingNote(options.route)}${RESET}`);
  if (options.maxCostUsd !== undefined) {
    lines.push(`${DIM}The run stops at about $${options.maxCostUsd.toFixed(2)}.${RESET}`);
  }
  return lines;
}
