import type { QuotaSource } from "@slopsec/processor";
import { BOLD, DIM, RED, RESET } from "./formatters.js";

const SOURCES: Record<QuotaSource, { label: string; advice: string }> = {
  "claude-subscription": {
    label: "Claude Pro/Max subscription",
    advice: "Wait for the limit to reset, or use another account or an API key.",
  },
  "openai-subscription": {
    label: "ChatGPT subscription",
    advice: "Wait for the limit to reset, or use another account or an API key.",
  },
  "anthropic-credits": {
    label: "Anthropic API credits",
    advice: "Add credits to your Anthropic account.",
  },
  "openai-quota": {
    label: "OpenAI API quota",
    advice: "Add credits to your OpenAI account, or raise its limit.",
  },
  unknown: {
    label: "AI provider quota",
    advice: "Add credits to your AI provider account, or raise its limit.",
  },
};

/** The message for a run that stopped because the model credential ran out of quota. */
export function renderQuotaMessage(args: {
  source: QuotaSource;
  rawMessage: string;
  command: "process" | "revalidate";
  projectId: string;
  focus: string;
}): string {
  const { source, rawMessage, command, projectId, focus } = args;
  const { label, advice } = SOURCES[source];
  const lines = ["", `${RED}${BOLD}✘ Stopped: ${label} exhausted${RESET}`, "", `  ${advice}`];

  // The provider's own message, on one short line.
  const tail = rawMessage.replace(/\s+/g, " ").trim().slice(0, 200);
  if (tail) {
    lines.push("");
    lines.push(`  ${DIM}Upstream: ${tail}${RESET}`);
  }

  // Re-run hint so the user has something obvious to copy after fixing.
  lines.push("");
  const flags = `--project-id ${projectId} --focus ${focus}`;
  lines.push(`  ${DIM}After fixing, re-run:  npx slopsec ${command} ${flags}${RESET}`);
  lines.push("");

  return lines.join("\n");
}
