import fs from "node:fs";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { FileRecord, Finding, Severity, Triage, TriagePriority } from "@slopsec/core";
import {
  completeRun,
  createRunMeta,
  dataDir,
  defaultConcurrency,
  LATEST_MODELS,
  loadAllFileRecords,
  readProjectConfig,
  writeFileRecord,
  writeRunMeta,
} from "@slopsec/core";
import { renderFocusTriageCriteria } from "./prompt/focus-prompts.js";
import { requireFocus } from "./require-focus.js";
import { RunPool } from "./run-pool.js";

const TRIAGE_BATCH_SIZE = 30;

interface TriageVerdict {
  title: string;
  priority: TriagePriority;
  changeRisk: Triage["changeRisk"];
  win: Triage["win"];
  reasoning: string;
}

interface TriageProgress {
  type: "batch_started" | "batch_complete" | "all_complete";
  message: string;
}

export async function triage(params: {
  projectId: string;
  /** Default: every severity. */
  severity?: Severity;
  force?: boolean;
  limit?: number;
  concurrency?: number;
  /** Limits shared with other runs. Replaces `concurrency`. */
  pool?: RunPool;
  model?: string;
  onProgress?: (progress: TriageProgress) => void;
}): Promise<{ triaged: number; p0: number; p1: number; p2: number; skip: number }> {
  const { projectId, force = false, model = LATEST_MODELS.triage } = params;

  const emit = (progress: TriageProgress) => {
    try {
      params.onProgress?.(progress);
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
  emit({ type: "batch_started", message: `Loading file records for ${projectId}...` });
  const records = loadAllFileRecords(projectId);
  emit({
    type: "batch_complete",
    message: `Loaded ${records.length} records in ${((Date.now() - startLoad) / 1000).toFixed(1)}s`,
  });

  emit({ type: "batch_started", message: `Filtering ${severityLabel} findings...` });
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

  emit({
    type: "batch_complete",
    message: `${totalFindings} ${severityLabel} findings total, ${alreadyTriaged} already triaged, ${toTriage.length} to process`,
  });

  if (toTriage.length === 0) {
    emit({ type: "all_complete", message: "No findings to triage" });
    return { triaged: 0, p0: 0, p1: 0, p2: 0, skip: 0 };
  }

  const meta = createRunMeta({
    projectId,
    rootPath: project.rootPath,
    type: "revalidate",
    processorConfig: { agentType: "triage", model, modelConfig: {} },
  });
  writeRunMeta(meta);

  let totalTriaged = 0;
  let p0 = 0,
    p1 = 0,
    p2 = 0,
    skip = 0;
  let batchesCompleted = 0;
  let batchesInFlight = 0;
  const pool =
    params.pool ?? new RunPool({ concurrency: params.concurrency ?? defaultConcurrency() });

  const batches: (typeof toTriage)[] = [];
  for (let i = 0; i < toTriage.length; i += TRIAGE_BATCH_SIZE) {
    batches.push(toTriage.slice(i, i + TRIAGE_BATCH_SIZE));
  }

  async function triageBatch(batch: typeof toTriage, batchIdx: number) {
    batchesInFlight++;
    emit({
      type: "batch_started",
      message: `Triaging batch ${batchIdx + 1}/${batches.length} (${batch.length} findings, ${batchesInFlight} in flight)`,
    });

    const findingsList = batch
      .map((item, idx) => {
        return `### ${idx + 1}. ${item.finding.title}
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
    "title": "exact title",
    "priority": "P0" | "P1" | "P2" | "skip",
    "changeRisk": "low" | "medium" | "high",
    "win": "large" | "medium" | "small",
    "reasoning": "1-2 sentences"
  }
]
\`\`\``;

    try {
      let resultText = "";

      for await (const message of query({
        prompt,
        options: {
          allowedTools: [],
          permissionMode: "dontAsk",
          maxTurns: 1,
          model,
        },
      })) {
        const msg = message as Record<string, any>;
        if (msg.type === "result" && msg.subtype === "success") {
          resultText = msg.result;
        }
      }

      const jsonMatch = resultText.match(/```json\s*([\s\S]*?)```/);
      const jsonStr = jsonMatch ? jsonMatch[1].trim() : resultText.trim();
      let verdicts: TriageVerdict[] = [];
      try {
        verdicts = JSON.parse(jsonStr);
      } catch {}

      for (const verdict of verdicts) {
        const item = batch.find((b) => b.finding.title === verdict.title);
        if (!item) continue;

        item.finding.triage = {
          priority: verdict.priority,
          changeRisk: verdict.changeRisk,
          win: verdict.win,
          reasoning: verdict.reasoning,
          triagedAt: new Date().toISOString(),
          model,
        };
        totalTriaged++;
        if (verdict.priority === "P0") p0++;
        else if (verdict.priority === "P1") p1++;
        else if (verdict.priority === "P2") p2++;
        else skip++;
      }

      const dirtyRecords = new Set(batch.map((b) => b.record));
      for (const record of dirtyRecords) {
        writeFileRecord(record);
      }

      batchesInFlight--;
      batchesCompleted++;
      emit({
        type: "batch_complete",
        message: `Batch ${batchIdx + 1}/${batches.length}: ${verdicts.length} triaged (P0:${verdicts.filter((v) => v.priority === "P0").length} P1:${verdicts.filter((v) => v.priority === "P1").length} P2:${verdicts.filter((v) => v.priority === "P2").length} skip:${verdicts.filter((v) => v.priority === "skip").length}) (${batchesInFlight} in flight, ${batchesCompleted}/${batches.length} done)`,
      });
    } catch (err) {
      batchesInFlight--;
      batchesCompleted++;
      emit({
        type: "batch_complete",
        message: `Batch ${batchIdx + 1}/${batches.length} failed: ${err instanceof Error ? err.message : String(err)} (${batchesInFlight} in flight, ${batchesCompleted}/${batches.length} done)`,
      });
    }
  }

  await Promise.all(batches.map((batch, i) => pool.run(projectId, () => triageBatch(batch, i))));

  completeRun(projectId, meta.runId, "done", {
    findingsRevalidated: totalTriaged,
  });

  emit({
    type: "all_complete",
    message: `Triage complete: ${totalTriaged} findings — P0:${p0} P1:${p1} P2:${p2} skip:${skip}`,
  });

  return { triaged: totalTriaged, p0, p1, p2, skip };
}
