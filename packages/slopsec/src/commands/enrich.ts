import type { Severity } from "@slopsec/core";
import { enrich } from "@slopsec/processor";
import { resolveScannedFocuses } from "../focus.js";
import { BOLD, DIM, GREEN, RESET } from "../formatters.js";
import { resolveProjectId } from "../resolve-project-id.js";

export async function enrichCommand(opts: {
  projectId?: string;
  focus?: string;
  filter?: string;
  force?: boolean;
  concurrency?: number;
  minSeverity?: string;
}) {
  const focuses = resolveScannedFocuses(resolveProjectId(opts.projectId), opts.focus);
  const minSeverity = opts.minSeverity as Severity | undefined;

  for (const { projectId } of focuses) {
    console.log(
      `${BOLD}Enriching${RESET} files with git history for project ${BOLD}${projectId}${RESET}`,
    );
    if (opts.filter) console.log(`  Filter: ${opts.filter}`);
    if (minSeverity) console.log(`  Min severity: ${minSeverity}`);
    if (opts.concurrency) console.log(`  Concurrency: ${opts.concurrency}`);
    console.log();

    const result = await enrich({
      projectId,
      filter: opts.filter,
      force: opts.force,
      concurrency: opts.concurrency,
      minSeverity,
      onProgress(progress) {
        if (progress.type === "file") {
          console.log(
            `  ${DIM}[${progress.current}/${progress.total}]${RESET} ${progress.message}`,
          );
        } else {
          console.log(`\n${GREEN}${progress.message}${RESET}`);
        }
      },
    });

    if (result.enriched === 0) {
      console.log("No files to enrich (no findings, or already enriched — use --force).");
    }
  }
}
