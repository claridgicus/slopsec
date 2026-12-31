import fs from "node:fs";
import path from "node:path";
import type { FileRecord, Finding, Severity } from "@slopsec/core";
import { loadAllFileRecords, reportJsonPath, reportMdPath } from "@slopsec/core";
import { getFocus } from "@slopsec/processor";
import { resolveScannedFocuses } from "../focus.js";
import { BOLD, DIM, RESET, severityColor } from "../formatters.js";
import { resolveProjectId } from "../resolve-project-id.js";

const SEVERITIES: Severity[] = ["HIGH", "MEDIUM", "LOW"];
const STDOUT_PER_SEVERITY_LIMIT = 10;

function generateMarkdown(records: FileRecord[], projectId: string, focus: string): string {
  const allFindings: (Finding & { filePath: string })[] = [];
  for (const r of records) {
    for (const f of r.findings) {
      allFindings.push({ ...f, filePath: r.filePath });
    }
  }

  const bySeverity: Record<Severity, typeof allFindings> = { HIGH: [], MEDIUM: [], LOW: [] };
  for (const f of allFindings) {
    bySeverity[f.severity].push(f);
  }

  const analyzedCount = records.filter((r) => r.status === "analyzed").length;

  let md = `# ${getFocus(focus).label}\n\n`;
  md += `| Field | Value |\n|-------|-------|\n`;
  md += `| Project | ${projectId} |\n`;
  md += `| Date | ${new Date().toISOString()} |\n`;
  md += `| Files tracked | ${records.length} |\n`;
  md += `| Files analyzed | ${analyzedCount} |\n`;
  md += `| Total findings | ${allFindings.length} |\n`;
  md += `\n`;

  md += `## Summary\n\n`;
  md += `| Severity | Count |\n|----------|-------|\n`;
  md += `| HIGH | ${bySeverity.HIGH.length} |\n`;
  md += `| MEDIUM | ${bySeverity.MEDIUM.length} |\n`;
  md += `| LOW | ${bySeverity.LOW.length} |\n\n`;

  for (const severity of SEVERITIES) {
    const findings = bySeverity[severity];
    if (findings.length === 0) continue;

    md += `## ${severity} (${findings.length})\n\n`;
    for (const f of findings) {
      md += `### ${f.title}\n\n`;
      const record = records.find((r) => r.filePath === f.filePath);
      md += `- **File:** \`${f.filePath}\`\n`;
      if (record?.gitInfo?.recentCommitters?.length) {
        const committers = record.gitInfo.recentCommitters
          .map((c) => `${c.name} <${c.email}>`)
          .join(", ");
        md += `- **Recent committers:** ${committers}\n`;
      }
      md += `- **Lines:** ${f.lineNumbers.join(", ")}\n`;
      md += `- **Category:** ${f.category}\n`;
      md += `- **Confidence:** ${f.confidence}\n`;
      if (f.revalidation) {
        const v = f.revalidation;
        const icon =
          v.verdict === "true-positive"
            ? "confirmed"
            : v.verdict === "false-positive"
              ? "~~false positive~~"
              : "uncertain";
        md += `- **Revalidation:** ${icon}\n`;
        md += `- **Reasoning:** ${v.reasoning}\n`;
      }
      md += `\n${f.description}\n\n`;
      md += `**Recommendation:** ${f.recommendation}\n\n`;
      md += `---\n\n`;
    }
  }

  return md;
}

export async function reportCommand(opts: { projectId?: string; focus?: string; runId?: string }) {
  for (const { projectId, focus } of resolveScannedFocuses(
    resolveProjectId(opts.projectId),
    opts.focus,
  )) {
    writeReport(projectId, focus, opts.runId);
  }
}

function writeReport(projectId: string, focus: string, runId?: string): void {
  let records: FileRecord[] = loadAllFileRecords(projectId);

  if (runId) {
    records = records.filter((r) => r.analysisHistory.some((a) => a.runId === runId));
  }
  records = records.filter((r) => r.status === "analyzed");

  if (records.length === 0) {
    console.log(`No analyzed files for ${projectId}. Run \`slopsec process\` first.`);
    return;
  }

  const findingsBySeverity: Record<Severity, (Finding & { filePath: string })[]> = {
    HIGH: [],
    MEDIUM: [],
    LOW: [],
  };
  for (const r of records) {
    for (const f of r.findings) {
      findingsBySeverity[f.severity].push({ ...f, filePath: r.filePath });
    }
  }
  const totalFindings = SEVERITIES.reduce((sum, sev) => sum + findingsBySeverity[sev].length, 0);

  const jsonPath = reportJsonPath(projectId, runId);
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  const reportData = {
    projectId,
    generatedAt: new Date().toISOString(),
    runId: runId ?? null,
    summary: {
      filesAnalyzed: records.length,
      totalFindings,
      high: findingsBySeverity.HIGH.length,
      medium: findingsBySeverity.MEDIUM.length,
      low: findingsBySeverity.LOW.length,
    },
    files: records.map((r) => ({
      filePath: r.filePath,
      findings: r.findings,
      analysisHistory: r.analysisHistory,
    })),
  };
  fs.writeFileSync(jsonPath, JSON.stringify(reportData, null, 2) + "\n");

  const mdPath = reportMdPath(projectId, runId);
  fs.writeFileSync(mdPath, generateMarkdown(records, projectId, focus));

  printStdoutSummary({
    title: getFocus(focus).label,
    projectId,
    runId,
    records,
    findingsBySeverity,
    totalFindings,
    jsonPath,
    mdPath,
  });
}

function printStdoutSummary(args: {
  title: string;
  projectId: string;
  runId?: string;
  records: FileRecord[];
  findingsBySeverity: Record<Severity, (Finding & { filePath: string })[]>;
  totalFindings: number;
  jsonPath: string;
  mdPath: string;
}) {
  const { title, projectId, runId, records, findingsBySeverity, totalFindings, jsonPath, mdPath } =
    args;
  const date = new Date().toISOString().slice(0, 10);

  console.log();
  console.log(`${BOLD}${title} — ${projectId}${RESET}`);
  console.log(`${DIM}Generated ${date}${runId ? ` · run ${runId}` : ""}${RESET}`);
  console.log();
  console.log(`  Files analyzed: ${records.length}`);
  console.log(`  Findings:       ${totalFindings}`);
  console.log();

  // Severity breakdown — show every severity even if zero so the
  // reader sees the shape of the result, not just what fired.
  for (const severity of SEVERITIES) {
    const count = findingsBySeverity[severity].length;
    const padded = severity.padEnd(8);
    const color = count > 0 ? severityColor(severity) : DIM;
    console.log(`  ${color}${padded}${RESET}  ${count}`);
  }

  // Top findings, severity-ordered. Skips false-positive/fixed/duplicate
  // verdicts — those are noise once revalidate has run (duplicates point
  // at a primary that's still in the list).
  for (const severity of SEVERITIES) {
    const findings = findingsBySeverity[severity].filter((f) => {
      const v = f.revalidation?.verdict;
      return v !== "false-positive" && v !== "fixed" && v !== "duplicate";
    });
    if (findings.length === 0) continue;

    console.log();
    console.log(`${severityColor(severity)}${BOLD}${severity}${RESET} (${findings.length})`);
    for (const f of findings.slice(0, STDOUT_PER_SEVERITY_LIMIT)) {
      const lines = f.lineNumbers.length > 0 ? `:${f.lineNumbers[0]}` : "";
      console.log(`  • ${f.title}`);
      console.log(`    ${DIM}${f.filePath}${lines}${RESET}`);
    }
    const remaining = findings.length - STDOUT_PER_SEVERITY_LIMIT;
    if (remaining > 0) {
      console.log(`    ${DIM}… and ${remaining} more${RESET}`);
    }
  }

  console.log();
  console.log(`${DIM}Reports written:${RESET}`);
  console.log(`  ${jsonPath}`);
  console.log(`  ${mdPath}`);
}
