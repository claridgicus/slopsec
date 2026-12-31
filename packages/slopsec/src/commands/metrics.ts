import type { FileRecord, Severity } from "@slopsec/core";
import { loadAllFileRecords, SEVERITY_ORDER } from "@slopsec/core";
import { discoverProjects } from "../discover-projects.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";

interface TokenStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

interface AgentStats {
  analyses: number;
  cost: number;
  turns: number;
  tokens: TokenStats;
}

interface ProjectMetrics {
  projectId: string;
  totalFiles: number;
  analyzed: number;
  pending: number;
  findings: number;
  bySeverity: Record<string, number>;
  byCategory: Record<string, number>;
  byCategoryTP: Record<string, number>;
  byTriage: Record<string, number>;
  revalidation: {
    tp: number;
    fp: number;
    fixed: number;
    uncertain: number;
    pending: number;
  };
  cost: number;
  analysisCount: number;
  tokens: TokenStats;
  byAgent: Record<string, AgentStats>;
}

function emptyTokens(): TokenStats {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
}

function emptyMetrics(projectId: string): ProjectMetrics {
  return {
    projectId,
    totalFiles: 0,
    analyzed: 0,
    pending: 0,
    findings: 0,
    bySeverity: {},
    byCategory: {},
    byCategoryTP: {},
    byTriage: {},
    revalidation: { tp: 0, fp: 0, fixed: 0, uncertain: 0, pending: 0 },
    cost: 0,
    analysisCount: 0,
    tokens: emptyTokens(),
    byAgent: {},
  };
}

function addRecords(m: ProjectMetrics, records: FileRecord[], minSeverity: Severity): void {
  for (const record of records) {
    m.totalFiles++;
    if (record.status === "analyzed") m.analyzed++;
    else if (record.status === "pending" || record.status === "error") m.pending++;

    for (const f of record.findings) {
      if (SEVERITY_ORDER[f.severity] > SEVERITY_ORDER[minSeverity]) continue;
      m.findings++;
      m.bySeverity[f.severity] = (m.bySeverity[f.severity] || 0) + 1;
      const category = f.category || "unknown";
      m.byCategory[category] = (m.byCategory[category] || 0) + 1;

      if (f.triage?.priority) {
        m.byTriage[f.triage.priority] = (m.byTriage[f.triage.priority] || 0) + 1;
      }

      const verdict = f.revalidation?.verdict;
      if (verdict === "true-positive") {
        m.revalidation.tp++;
        m.byCategoryTP[category] = (m.byCategoryTP[category] || 0) + 1;
      } else if (verdict === "false-positive") m.revalidation.fp++;
      else if (verdict === "fixed") m.revalidation.fixed++;
      else if (verdict === "uncertain") m.revalidation.uncertain++;
      else if (!verdict) m.revalidation.pending++;
    }

    // Analysis history — cost / tokens / agent breakdown. These don't depend
    // on `--min-severity`: cost and capacity are about the work done, not
    // about which findings the user wants to look at right now.
    for (const a of record.analysisHistory) {
      m.analysisCount++;
      m.cost += a.costUsd ?? 0;
      const u = a.usage;
      if (u) {
        m.tokens.input += u.inputTokens;
        m.tokens.output += u.outputTokens;
        m.tokens.cacheRead += u.cacheReadInputTokens;
        m.tokens.cacheCreation += u.cacheCreationInputTokens;
      }

      const agentKey = a.model ? `${a.agentType} / ${a.model}` : a.agentType;
      const stats = (m.byAgent[agentKey] ??= {
        analyses: 0,
        cost: 0,
        turns: 0,
        tokens: emptyTokens(),
      });
      stats.analyses++;
      stats.cost += a.costUsd ?? 0;
      stats.turns += a.numTurns ?? 0;
      if (u) {
        stats.tokens.input += u.inputTokens;
        stats.tokens.output += u.outputTokens;
        stats.tokens.cacheRead += u.cacheReadInputTokens;
        stats.tokens.cacheCreation += u.cacheCreationInputTokens;
      }
    }
  }
}

export function formatCost(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(0)}`;
}

export function formatTokens(n: number): string {
  if (n === 0) return "0";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(1)}B`;
}

export function formatPct(numerator: number, denominator: number): string {
  if (denominator === 0) return "—";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

/**
 * Cache hit rate = cached input / total input.
 *
 * `inputTokens` is the *uncached* portion (Anthropic convention; the codex
 * adapter normalizes to match), so total input is the sum of all three
 * buckets. `cacheCreation` tokens are uncached too — they're paying full
 * price to populate the cache for next time.
 */
export function formatCacheHitRate(tokens: {
  input: number;
  cacheRead: number;
  cacheCreation: number;
}): string {
  const totalInput = tokens.input + tokens.cacheRead + tokens.cacheCreation;
  return formatPct(tokens.cacheRead, totalInput);
}

function line(width: number): string {
  return "─".repeat(width);
}

function visibleLength(s: string): number {
  return s.replace(/\x1b\[[0-9;]*m/g, "").length;
}

function row(cols: string[], widths: number[], alignRight: number[] = []): string {
  return (
    "│ " +
    cols
      .map((c, i) => {
        const pad = widths[i] - visibleLength(c);
        if (alignRight.includes(i)) return " ".repeat(Math.max(0, pad)) + c;
        return c + " ".repeat(Math.max(0, pad));
      })
      .join(" │ ") +
    " │"
  );
}

function headerRow(cols: string[], widths: number[]): string {
  return (
    `┌${widths.map((w) => line(w + 2)).join("┬")}┐\n` +
    row(
      cols.map((c) => `${BOLD}${c}${RESET}`),
      widths,
    ) +
    "\n" +
    `├${widths.map((w) => line(w + 2)).join("┼")}┤`
  );
}

function midRow(widths: number[]): string {
  return `├${widths.map((w) => line(w + 2)).join("┼")}┤`;
}

function footerRow(widths: number[]): string {
  return `└${widths.map((w) => line(w + 2)).join("┴")}┘`;
}

function dimZero(n: number, color?: string): string {
  if (n === 0) return `${DIM}0${RESET}`;
  if (color) return `${color}${n}${RESET}`;
  return String(n);
}

export function metricsCommand(opts: { projectId?: string; minSeverity?: Severity }) {
  const projectIds = opts.projectId ? [opts.projectId] : discoverProjects();
  const minSev = opts.minSeverity ?? "LOW";

  const totals = emptyMetrics("TOTAL");
  const allMetrics = projectIds.map((id) => {
    const metrics = emptyMetrics(id);
    const records = loadAllFileRecords(id);
    addRecords(metrics, records, minSev);
    addRecords(totals, records, minSev);
    return metrics;
  });

  console.log(`\n${BOLD}Findings${RESET} (min severity: ${minSev})\n`);

  const sevW = [22, 6, 5, 5, 5, 5, 5, 5];
  const sevH = ["Project", "Files", "Done", "HIGH", "MED", "LOW", "TP", "FP"];
  const sevRightCols = [1, 2, 3, 4, 5, 6, 7];

  console.log(headerRow(sevH, sevW));

  for (const m of allMetrics) {
    const sev = m.bySeverity;
    const r = m.revalidation;
    console.log(
      row(
        [
          m.projectId,
          String(m.totalFiles),
          dimZero(m.analyzed),
          dimZero(sev.HIGH || 0, YELLOW),
          dimZero(sev.MEDIUM || 0, CYAN),
          dimZero(sev.LOW || 0),
          dimZero(r.tp, GREEN),
          dimZero(r.fp, RED),
        ],
        sevW,
        sevRightCols,
      ),
    );
  }

  if (allMetrics.length > 1) {
    const t = totals;
    console.log(midRow(sevW));
    console.log(
      row(
        [
          `${BOLD}TOTAL${RESET}`,
          `${BOLD}${t.totalFiles}${RESET}`,
          `${BOLD}${t.analyzed}${RESET}`,
          `${BOLD}${YELLOW}${t.bySeverity.HIGH || 0}${RESET}`,
          `${BOLD}${CYAN}${t.bySeverity.MEDIUM || 0}${RESET}`,
          `${BOLD}${t.bySeverity.LOW || 0}${RESET}`,
          `${BOLD}${GREEN}${t.revalidation.tp}${RESET}`,
          `${BOLD}${RED}${t.revalidation.fp}${RESET}`,
        ],
        sevW,
        sevRightCols,
      ),
    );
  }
  console.log(footerRow(sevW));

  // Costs come from analysisHistory across every record, regardless of
  // --min-severity. A run that produced no findings still incurred cost.
  if (totals.analysisCount > 0) {
    console.log(`\n${BOLD}Cost & Tokens${RESET}\n`);

    const costW = [22, 9, 10, 8, 8, 9, 11];
    const costH = ["Project", "Analyses", "Cost", "Input", "Output", "Cache Hit", "$/Analysis"];
    const costRight = [1, 2, 3, 4, 5, 6];
    console.log(headerRow(costH, costW));

    for (const m of allMetrics) {
      if (m.analysisCount === 0) continue;
      const cacheHit = formatCacheHitRate(m.tokens);
      const perAnalysis = m.cost / m.analysisCount;
      console.log(
        row(
          [
            m.projectId,
            String(m.analysisCount),
            formatCost(m.cost),
            formatTokens(m.tokens.input),
            formatTokens(m.tokens.output),
            cacheHit,
            formatCost(perAnalysis),
          ],
          costW,
          costRight,
        ),
      );
    }

    if (allMetrics.filter((m) => m.analysisCount > 0).length > 1) {
      console.log(midRow(costW));
      const cacheHit = formatCacheHitRate(totals.tokens);
      const perAnalysis = totals.cost / totals.analysisCount;
      console.log(
        row(
          [
            `${BOLD}TOTAL${RESET}`,
            `${BOLD}${totals.analysisCount}${RESET}`,
            `${BOLD}${formatCost(totals.cost)}${RESET}`,
            `${BOLD}${formatTokens(totals.tokens.input)}${RESET}`,
            `${BOLD}${formatTokens(totals.tokens.output)}${RESET}`,
            `${BOLD}${cacheHit}${RESET}`,
            `${BOLD}${formatCost(perAnalysis)}${RESET}`,
          ],
          costW,
          costRight,
        ),
      );
    }
    console.log(footerRow(costW));
  }

  const agentEntries = Object.entries(totals.byAgent).sort((a, b) => b[1].cost - a[1].cost);
  if (agentEntries.length > 0) {
    console.log(`\n${BOLD}By Agent / Model${RESET}\n`);

    const agW = [36, 9, 10, 11, 8];
    const agH = ["Agent / Model", "Analyses", "Cost", "$/Analysis", "Avg Turns"];
    const agRight = [1, 2, 3, 4];
    console.log(headerRow(agH, agW));
    for (const [agent, s] of agentEntries) {
      const avgCost = s.cost / s.analyses;
      const avgTurns = (s.turns / s.analyses).toFixed(1);
      console.log(
        row(
          [agent, String(s.analyses), formatCost(s.cost), formatCost(avgCost), avgTurns],
          agW,
          agRight,
        ),
      );
    }
    console.log(footerRow(agW));
  }

  const triageTotal = Object.values(totals.byTriage).reduce((a, b) => a + b, 0);
  if (triageTotal > 0) {
    console.log(`\n${BOLD}Triage Breakdown${RESET}\n`);

    const trW = [22, 5, 5, 5, 6];
    const trH = ["Project", "P0", "P1", "P2", "Skip"];
    const trRight = [1, 2, 3, 4];
    console.log(headerRow(trH, trW));
    for (const m of allMetrics) {
      const t = m.byTriage;
      if (Object.values(t).reduce((a, b) => a + b, 0) === 0) continue;
      console.log(
        row(
          [
            m.projectId,
            dimZero(t.P0 || 0, RED),
            dimZero(t.P1 || 0, YELLOW),
            dimZero(t.P2 || 0),
            dimZero(t.skip || 0),
          ],
          trW,
          trRight,
        ),
      );
    }
    console.log(footerRow(trW));
  }

  if (totals.revalidation.tp > 0) {
    console.log(`\n${BOLD}True Positives by Category${RESET}\n`);

    const vtW = [30, 4, 5, 5];
    const vtH = ["Category", "TP", "Total", "Rate"];
    console.log(headerRow(vtH, vtW));

    const categories = Object.entries(totals.byCategory).sort(
      (a, b) => (totals.byCategoryTP[b[0]] || 0) - (totals.byCategoryTP[a[0]] || 0),
    );

    let otherTP = 0;
    let otherTotal = 0;
    let otherCount = 0;

    for (const [category, total] of categories) {
      const tp = totals.byCategoryTP[category] || 0;
      const isOther = category.startsWith("other-");

      if (isOther && tp <= 2) {
        otherTP += tp;
        otherTotal += total;
        otherCount++;
        continue;
      }

      if (tp === 0) continue;

      const rate = Math.round((tp / total) * 100);
      const rateStr =
        rate === 100
          ? `${GREEN}${rate}%${RESET}`
          : rate >= 90
            ? `${YELLOW}${rate}%${RESET}`
            : `${rate}%`;

      console.log(row([category, `${GREEN}${tp}${RESET}`, String(total), rateStr], vtW, [1, 2, 3]));
    }

    if (otherCount > 0 && otherTP > 0) {
      const rate = Math.round((otherTP / otherTotal) * 100);
      console.log(
        row(
          [
            `${DIM}other (${otherCount} categories)${RESET}`,
            `${GREEN}${otherTP}${RESET}`,
            String(otherTotal),
            `${rate}%`,
          ],
          vtW,
          [1, 2, 3],
        ),
      );
    }
    console.log(footerRow(vtW));
  }

  const footerBits: string[] = [];
  footerBits.push(`Files: ${totals.analyzed} analyzed, ${totals.pending} pending`);
  const { pending, uncertain, fixed } = totals.revalidation;
  if (pending > 0) footerBits.push(`${pending} findings pending revalidation`);
  if (uncertain > 0) footerBits.push(`${uncertain} uncertain`);
  if (fixed > 0) footerBits.push(`${fixed} fixed`);
  console.log();
  console.log(`${DIM}${footerBits.join(" • ")}${RESET}`);
  console.log();
}
