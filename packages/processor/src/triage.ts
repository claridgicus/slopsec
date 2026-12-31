import fs from "node:fs";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { FileRecord, Finding, Severity, TriagePriority } from "@slopsec/core";
import {
  completeRun,
  createRunMeta,
  dataDir,
  findingSchema,
  loadAllFileRecords,
  readProjectConfig,
  writeFileRecord,
  writeRunMeta,
} from "@slopsec/core";
import { buildClaudeEnv, CLAUDE_CODE_EXECUTABLE } from "./agents/claude-agent-sdk.js";
import { parseAgentJsonArray } from "./agents/shared.js";
import { renderFocusTriageCriteria } from "./prompt/focus-prompts.js";
import { requireFocus } from "./require-focus.js";
import type { RunPool } from "./run-pool.js";

const TRIAGE_BATCH_SIZE = 30;

const triageSchema = findingSchema.shape.triage.unwrap();

export async function triage(params: {
  projectId: string;
  /** Default: every severity. */
  severity?: Severity;
  force?: boolean;
  limit?: number;
  /** Limits shared with other runs. */
  pool: RunPool;
  model: string;
  onProgress?: (message: string) => void;
}): Promise<{
  triaged: number;
  /** Findings that got no usable verdict. They stay queued for the next run. */
  untriaged: number;
}> {
  const { projectId, force = false, pool, model } = params;

  const emit = (message: string) => {
    try {
      params.onProgress?.(message);
    } catch {}
  };

  const project = readProjectConfig(projectId);
  const focus = requireFocus(project);
  const { severity } = params;
  const severityLabel = severity ?? "all";

  let projectInfo = "";
  try {
    projectInfo = fs.readFileSync(path.join(dataDir(projectId), "INFO.md"), "utf-8");
  } catch {}

  const startLoad = Date.now();
  emit(`Loading file records for ${projectId}...`);
  const records = loadAllFileRecords(projectId);
  emit(`Loaded ${records.length} records in ${((Date.now() - startLoad) / 1000).toFixed(1)}s`);

  emit(`Filtering ${severityLabel} findings...`);
  const toTriage: { record: FileRecord; finding: Finding }[] = [];
  let totalFindings = 0;
  let alreadyTriaged = 0;

  for (const record of records) {
    for (const finding of record.findings) {
      if (severity && finding.severity !== severity) continue;
      totalFindings++;
      if (!force && finding.triage) {
        alreadyTriaged++;
        continue;
      }
      toTriage.push({ record, finding });
    }
  }

  if (params.limit && toTriage.length > params.limit) {
    toTriage.splice(params.limit);
  }

  emit(
    `${totalFindings} ${severityLabel} findings total, ${alreadyTriaged} already triaged, ${toTriage.length} to process`,
  );

  if (toTriage.length === 0) {
    emit("No findings to triage");
    return { triaged: 0, untriaged: 0 };
  }

  const meta = createRunMeta({
    projectId,
    rootPath: project.rootPath,
    type: "revalidate",
    processorConfig: { agentType: "triage", model, modelConfig: {} },
  });
  writeRunMeta(meta);

  const counts: Record<TriagePriority, number> = { P0: 0, P1: 0, P2: 0, skip: 0 };
  let totalTriaged = 0;
  let batchesCompleted = 0;
  let batchesInFlight = 0;

  const batches: (typeof toTriage)[] = [];
  for (let i = 0; i < toTriage.length; i += TRIAGE_BATCH_SIZE) {
    batches.push(toTriage.slice(i, i + TRIAGE_BATCH_SIZE));
  }

  async function triageBatch(batch: typeof toTriage, batchIdx: number) {
    batchesInFlight++;
    emit(
      `Triaging batch ${batchIdx + 1}/${batches.length} (${batch.length} findings, ${batchesInFlight} in flight)`,
    );

    const findingsList = batch
      .map((item, idx) => {
        return `### ${idx + 1}. ${item.finding.title}
- **Finding ID:** ${item.finding.findingId}
- **File:** \`${item.record.filePath}\`
- **Severity:** ${item.finding.severity}
- **Category:** ${item.finding.category}
- **Lines:** ${item.finding.lineNumbers.join(", ")}
- **Confidence:** ${item.finding.confidence}
- **Description:** ${item.finding.description}`;
      })
      .join("\n\n");

    const prompt = `You are an engineering lead. Given a list of findings, classify each by priority.

${projectInfo ? `## Project Context (summary only)\n\n${projectInfo.slice(0, 2000)}\n` : ""}

## Findings to Triage

${findingsList}

${renderFocusTriageCriteria(focus)}

## Output

\`\`\`json
[
  {
    "findingId": "exact Finding ID",
    "priority": "P0" | "P1" | "P2" | "skip",
    "changeRisk": "low" | "medium" | "high",
    "win": "large" | "medium" | "small",
    "reasoning": "1-2 sentences"
  }
]
\`\`\``;

    let outcome: string;
    try {
      let resultText = "";

      for await (const message of query({
        prompt,
        options: {
          allowedTools: [],
          permissionMode: "dontAsk",
          maxTurns: 1,
          model,
          ...(CLAUDE_CODE_EXECUTABLE ? { pathToClaudeCodeExecutable: CLAUDE_CODE_EXECUTABLE } : {}),
          env: buildClaudeEnv(),
        },
      })) {
        if (message.type !== "result") continue;
        if (message.subtype !== "success") {
          throw new Error(message.errors?.join("; ") || message.subtype);
        }
        // API errors arrive as a "success" whose text is the error.
        if (message.is_error) throw new Error(message.result);
        resultText = message.result;
      }

      const verdicts = parseAgentJsonArray({
        resultText,
        parseFailurePrefix: "Triage output wasn't a parseable JSON array",
        nonArrayMessage: (parsed) => `Triage returned JSON but not an array. Got: ${typeof parsed}`,
      });

      const waiting = new Map(batch.map((item) => [item.finding.findingId, item]));
      const dirtyRecords = new Set<FileRecord>();
      for (const verdict of verdicts as ({ findingId?: string } | null)[]) {
        const item = waiting.get(verdict?.findingId?.trim?.());
        if (!item) continue;
        // Loading a record drops findings that don't match the schema, so an
        // invalid verdict must not reach disk.
        const parsed = triageSchema.safeParse({
          ...verdict,
          triagedAt: new Date().toISOString(),
          model,
        });
        if (!parsed.success) continue;

        waiting.delete(item.finding.findingId);
        item.finding.triage = parsed.data;
        dirtyRecords.add(item.record);
        counts[parsed.data.priority]++;
      }
      for (const record of dirtyRecords) writeFileRecord(record);

      const triaged = batch.length - waiting.size;
      totalTriaged += triaged;
      outcome = `: ${triaged} triaged`;
      if (waiting.size > 0) outcome += `, ${waiting.size} without a valid verdict`;
    } catch (err) {
      outcome = ` failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    batchesInFlight--;
    batchesCompleted++;
    emit(
      `Batch ${batchIdx + 1}/${batches.length}${outcome} (${batchesInFlight} in flight, ${batchesCompleted}/${batches.length} done)`,
    );
  }

  await Promise.all(batches.map((batch, i) => pool.run(projectId, () => triageBatch(batch, i))));

  const untriaged = toTriage.length - totalTriaged;
  completeRun(projectId, meta.runId, untriaged > 0 ? "error" : "done", {
    findingsRevalidated: totalTriaged,
  });

  const summary = `${totalTriaged} findings — P0:${counts.P0} P1:${counts.P1} P2:${counts.P2} skip:${counts.skip}`;
  emit(
    untriaged > 0
      ? `Triage incomplete: ${summary}, ${untriaged} not triaged. Run it again to retry them.`
      : `Triage complete: ${summary}`,
  );
  return { triaged: totalTriaged, untriaged };
}
