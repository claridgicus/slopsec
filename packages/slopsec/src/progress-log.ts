import type { ProcessProgress } from "@slopsec/processor";
import { BOLD, CYAN, DIM, GREEN, RED, RESET } from "./formatters.js";

/** Render agent progress as lines. Never throws, so a bad event can't end a run. */
export function progressLogger(log: (line?: string) => void): (progress: ProcessProgress) => void {
  const agentColors: Record<string, string> = { started: GREEN, complete: GREEN, error: RED };
  return (progress) => {
    try {
      if (progress.type === "batch_started") {
        log(
          `${BOLD}[${(progress.batchIndex ?? 0) + 1}/${progress.totalBatches}]${RESET} ${progress.message}`,
        );
      } else if (progress.type === "agent_progress") {
        const event = progress.agentProgress;
        if (!event) return;
        if (event.type === "tool_use") log(`  ${CYAN}tool:${RESET} ${event.message}`);
        else log(`  ${agentColors[event.type] ?? DIM}${event.message}${RESET}`);
      } else {
        log(`  ${DIM}${progress.message}${RESET}`);
      }
    } catch (err) {
      console.error(`[progress render error: ${err instanceof Error ? err.message : String(err)}]`);
    }
  };
}
